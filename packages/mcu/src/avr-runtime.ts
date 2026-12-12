import {
  ADCMuxInputType,
  AVRADC,
  AVRClock,
  AVREEPROM,
  AVRIOPort,
  AVRSPI,
  AVRTimer,
  AVRTWI,
  AVRUSART,
  AVRWatchdog,
  CPU,
  EEPROMMemoryBackend,
  PinState,
  adcConfig,
  avrInstruction,
  clockConfig,
  eepromConfig,
  portBConfig,
  portCConfig,
  portDConfig,
  spiConfig,
  timer0Config,
  timer1Config,
  timer2Config,
  twiConfig,
  usart0Config,
  watchdogConfig,
} from 'avr8js';
import {
  LogicPin,
  createIssue,
  type CircuitElement,
  type Issue,
  type NodeName,
  type Solver,
} from '@circuit-sim/core';
import type { BusDirectory, CoSimulation, I2cTarget } from '@circuit-sim/parts';
import { AVR_CORES, type AvrBoardDescriptor, type BoardPinSpec, type Port } from './board.ts';

/**
 * How far the chip may run ahead of the circuit, s (SPEC 6.4: the co-simulation quantum).
 * The chip stops earlier at each change of an output and at every moment another part
 * needs the circuit to stop at, so an input that comes from such a part, or from the
 * user, is seen at the right instruction; one that a free-running analog circuit makes
 * on its own reaches the program at most this late (D106).
 */
export const QUANTUM = 100e-6;

/** How often a board held in reset looks again at its supply and reset pin, s. */
const RESET_POLL = 1e-3;

const EPS = 1e-12;

/** Internal pull-up of an ATmega328P port pin, Ω (datasheet: 20–50 kΩ). */
const PULL_UP = 35e3;

/** Rule ids raised by the emulated chip. */
export const MCU_RULES = {
  noProgram: 'MCU-NO-PROGRAM',
  i2cLine: 'MCU-I2C-LINE-LOW',
} as const;

interface LivePin {
  readonly spec: BoardPinSpec;
  readonly element: LogicPin;
  /** What the pin was last set to in the circuit. */
  applied: PinState | 'released';
  /** A level the USART or SPI is clocking out on the pin, over the port's own state. */
  override: boolean | null;
  /** True when nothing but this pin is on its net: its changes need not stop the chip. */
  readonly lonely: boolean;
}

interface Machine {
  readonly cpu: CPU;
  readonly ports: Readonly<Record<Port, AVRIOPort>>;
  readonly usart: AVRUSART;
  readonly twi: AVRTWI;
  readonly spi: AVRSPI;
  readonly adc: AVRADC;
  /** Simulation time of cycle 0, s. */
  readonly base: number;
}

/** A level the chip's serial peripherals put on a pin at a moment; null gives it back to the port. */
interface TimedLevel {
  readonly at: number;
  readonly pin: string;
  readonly level: boolean | null;
}

interface InputEvent {
  readonly pin: string;
  readonly level: boolean;
  readonly time: number;
}

/** Most bytes of serial output kept for the monitor while nobody collects them. */
const MAX_SERIAL_PENDING = 64 * 1024;

/**
 * An ATmega328P running a program (SPEC 7.1), emulated by avr8js: its port pins are logic
 * pins of the circuit; its ADC reads the true node voltages; its USART is the Serial
 * Monitor and drives TX; its TWI and SPI talk to the protocol devices of scripted parts
 * byte by byte (D105).
 *
 * The chip runs ahead of the circuit until one of its outputs changes, a bus transfer
 * needs an answer, or it reaches the quantum or the next moment another part acts. The
 * circuit is then stepped to that moment, the change is applied there, and the chip goes
 * on. A run is the same every time.
 */
export class AvrRuntime implements CoSimulation {
  readonly instanceId: string;
  state: Record<string, unknown> = {};
  display: Uint8ClampedArray | null = null;
  displayRevision = 0;
  onState: ((state: Record<string, unknown>) => void) | null = null;

  private readonly descriptor: AvrBoardDescriptor;
  private readonly program: Uint8Array | undefined;
  private readonly bus: BusDirectory;
  private readonly pins = new Map<string, LivePin>();
  private readonly pinAt = new Map<string, LivePin>();
  private readonly issueById = new Map<string, Issue>();
  private machine: Machine | null = null;
  private solver: Solver | null = null;
  private started = false;
  private dead = false;
  /** Set when the chip must stop before its next instruction. */
  private halt = false;
  /** An output changed at the chip's present time, which the circuit has not reached yet. */
  private outputPending = false;
  /**
   * After an output changed, the chip goes on only once the circuit has answered, one
   * clock later (the port's input synchroniser): a program that reads back a line it just
   * let go of sees what the circuit made of it, not the level from before.
   */
  private settleAt = -Infinity;
  /** A bus transfer that waits for a part's script to answer. */
  private busJob: (() => Promise<void>) | null = null;
  private inputs: InputEvent[] = [];
  private levels: TimedLevel[] = [];
  /** While held in reset: when to look again. */
  private pollAt = Infinity;
  private held = false;
  private serialOut: number[] = [];
  private serialIn: number[] = [];
  private eeprom: EEPROMMemoryBackend;
  /** The devices of the transfer under way on the I2C bus, and whether its lines are free. */
  private i2c: { targets: readonly I2cTarget[]; linesOk: boolean } | null = null;
  private rx: { start: number; history: { time: number; level: boolean }[] } | null = null;

  constructor(
    descriptor: AvrBoardDescriptor,
    program: Uint8Array | undefined,
    bus: BusDirectory,
    lonely: ReadonlySet<string> = new Set(),
  ) {
    this.descriptor = descriptor;
    this.instanceId = descriptor.instanceId;
    this.program = program;
    this.bus = bus;
    const core = AVR_CORES[descriptor.core];
    this.eeprom = new EEPROMMemoryBackend(core.eepromBytes);
    for (const spec of descriptor.pins) {
      const element = new LogicPin(
        `${descriptor.instanceId}/pin:${spec.id}`,
        [spec.node, spec.supply, spec.ground, spec.reference],
        {
          vil: spec.vil,
          vih: spec.vih,
          fractional: spec.fractional,
          rOut: spec.rOut,
          rPull: PULL_UP,
          onChange: (level, time) => {
            this.inputs.push({ pin: spec.id, level, time });
          },
        },
      );
      element.setMode('hi_z');
      const live: LivePin = {
        spec,
        element,
        applied: 'released',
        override: null,
        lonely: lonely.has(spec.id),
      };
      this.pins.set(spec.id, live);
      this.pinAt.set(`P${spec.port}${String(spec.bit)}`, live);
    }
  }

  get pinElements(): readonly {
    readonly element: CircuitElement;
    readonly pins: readonly (string | undefined)[];
  }[] {
    // The pins drive from the board's own rail: that current flows inside the board, not
    // through its 5V and GND header pins.
    return [...this.pins.values()].map((pin) => ({
      element: pin.element,
      pins: [pin.spec.id, undefined, undefined, undefined],
    }));
  }

  get issues(): readonly Issue[] {
    return [...this.issueById.values()];
  }

  /** True while the chip runs its program: it has one, is powered and out of reset. */
  get running(): boolean {
    return this.machine !== null && !this.held && !this.dead;
  }

  /** Simulation time the chip has reached, s. */
  get cpuTime(): number {
    const machine = this.machine;
    return machine === null
      ? Number.NaN
      : machine.base + machine.cpu.cycles / this.descriptor.clockHz;
  }

  /** The chip's EEPROM, kept over resets for the run (as on a real board). */
  get eepromBytes(): Uint8Array {
    return this.eeprom.memory;
  }

  private raise(issue: Issue): void {
    this.issueById.set(issue.id, issue);
  }

  // ----- the chip -------------------------------------------------------------------------

  private build(base: number): Machine {
    const core = AVR_CORES[this.descriptor.core];
    const flash = new Uint8Array(core.flashBytes).fill(0xff);
    if (this.program !== undefined) flash.set(this.program.subarray(0, core.flashBytes));
    const cpu = new CPU(new Uint16Array(flash.buffer), core.sramBytes);
    const clockHz = this.descriptor.clockHz;
    const ports = {
      B: new AVRIOPort(cpu, portBConfig),
      C: new AVRIOPort(cpu, portCConfig),
      D: new AVRIOPort(cpu, portDConfig),
    };
    new AVRTimer(cpu, timer0Config);
    new AVRTimer(cpu, timer1Config);
    new AVRTimer(cpu, timer2Config);
    const clock = new AVRClock(cpu, clockHz, clockConfig);
    new AVRWatchdog(cpu, watchdogConfig, clock);
    new AVREEPROM(cpu, this.eeprom, eepromConfig);
    const usart = new AVRUSART(cpu, usart0Config, clockHz);
    const twi = new AVRTWI(cpu, twiConfig, clockHz);
    const spi = new AVRSPI(cpu, spiConfig, clockHz);
    const adc = new AVRADC(cpu, adcConfig);
    const machine: Machine = { cpu, ports, usart, twi, spi, adc, base };

    for (const port of Object.values(ports)) {
      port.addListener(() => {
        this.portChanged(machine);
      });
    }
    usart.onByteTransmit = (value) => {
      this.transmit(machine, value);
    };
    usart.onConfigurationChange = () => {
      this.portChanged(machine);
    };
    adc.onADCRead = (input) => {
      this.convert(machine, input);
    };
    spi.onByte = (value) => {
      this.spiByte(machine, value);
    };
    this.connectTwi(machine);
    return machine;
  }

  /** A port's output or direction changed: the circuit must catch up before the chip goes on. */
  private portChanged(machine: Machine): void {
    if (machine !== this.machine) return;
    // A pin with nothing on its net changes nothing outside: no need to stop for it.
    let wired = false;
    for (const pin of this.pins.values()) {
      if (pin.lonely) continue;
      if (this.stateOf(machine, pin) !== pin.applied) {
        wired = true;
        break;
      }
    }
    if (!wired) return;
    this.outputPending = true;
    this.halt = true;
  }

  private stateOf(machine: Machine, pin: LivePin): PinState {
    if (pin.override !== null) return pin.override ? PinState.High : PinState.Low;
    const name = `P${pin.spec.port}${String(pin.spec.bit)}`;
    const usart = AVR_CORES[this.descriptor.core].usart;
    // With the transmitter on, TX is the USART's: idle high (datasheet 20.8.2).
    if (name === usart.tx && machine.usart.txEnable) return PinState.High;
    return machine.ports[pin.spec.port].pinState(pin.spec.bit);
  }

  /** Puts the pins (all of them by default) in the circuit as the chip now has them. */
  private syncPins(pins: Iterable<LivePin> = this.pins.values()): void {
    const machine = this.machine;
    for (const pin of pins) {
      const state = machine === null || this.held ? 'released' : this.stateOf(machine, pin);
      if (state === pin.applied) continue;
      pin.applied = state;
      const { element } = pin;
      switch (state) {
        case PinState.Low:
          element.setPull('none');
          element.setMode('output');
          element.write(false);
          break;
        case PinState.High:
          element.setPull('none');
          element.setMode('output');
          element.write(true);
          break;
        case PinState.InputPullUp:
          element.setMode('input');
          element.setPull('up');
          break;
        case PinState.Input:
          element.setMode('input');
          element.setPull('none');
          break;
        default:
          element.setPull('none');
          element.setMode('hi_z');
      }
    }
  }

  /** Set by the peripherals' callbacks, which run inside tick(). */
  private halted(): boolean {
    return this.halt;
  }

  private execute(machine: Machine, untilCycles: number): void {
    const { cpu } = machine;
    this.halt = false;
    while (cpu.cycles < untilCycles) {
      avrInstruction(cpu);
      cpu.tick();
      if (this.halted()) break;
    }
  }

  private cyclesAt(machine: Machine, time: number): number {
    return Math.ceil((time - machine.base) * this.descriptor.clockHz);
  }

  // ----- the peripherals ------------------------------------------------------------------

  private voltage(node: NodeName | undefined): number {
    const solver = this.solver;
    if (solver === null || node === undefined || !solver.hasNode(node)) return 0;
    const ground = this.descriptor.ground;
    return solver.voltage(node) - (solver.hasNode(ground) ? solver.voltage(ground) : 0);
  }

  private supplyVoltage(): number {
    return this.voltage(this.descriptor.supply);
  }

  /** An analog-to-digital conversion: the true node voltage against the chosen reference. */
  private convert(machine: Machine, input: Parameters<AVRADC['onADCRead']>[0]): void {
    const { adc } = machine;
    adc.avcc = this.supplyVoltage();
    adc.aref = this.voltage(this.descriptor.aref);
    const channel = (index: number): number => {
      const pin = [...this.pins.values()].find((candidate) => candidate.spec.adc === index);
      if (pin !== undefined) return this.voltage(pin.spec.node);
      const analog = this.descriptor.analogPins.find((candidate) => candidate.channel === index);
      return analog === undefined ? 0 : this.voltage(analog.node);
    };
    let volts = 0;
    switch (input.type) {
      case ADCMuxInputType.Constant:
        volts = input.voltage;
        break;
      case ADCMuxInputType.SingleEnded:
        volts = channel(input.channel);
        break;
      case ADCMuxInputType.Differential:
        volts = input.gain * (channel(input.positiveChannel) - channel(input.negativeChannel));
        break;
      case ADCMuxInputType.Temperature:
        // The sensor's typical output at 25 °C (datasheet 24.8: 314 mV).
        volts = 0.314;
        break;
    }
    const reference = adc.referenceVoltage;
    const raw = reference > 0 ? Math.floor((volts / reference) * 1024) : 1023;
    const result = Math.min(Math.max(raw, 0), 1023);
    machine.cpu.addClockEvent(() => {
      adc.completeADCRead(result);
    }, adc.sampleCycles);
  }

  /** A byte the USART sends: to the Serial Monitor, and as levels on TX. */
  private transmit(machine: Machine, value: number): void {
    if (this.serialOut.length < MAX_SERIAL_PENDING) this.serialOut.push(value);
    const tx = this.pinAt.get(AVR_CORES[this.descriptor.core].usart.tx);
    if (tx === undefined || tx.lonely) return;
    const { usart } = machine;
    const bit = 1 / usart.baudRate;
    let at = Math.max(this.cpuTime, this.solver?.time ?? 0);
    const levels: boolean[] = [false];
    let ones = 0;
    for (let k = 0; k < usart.bitsPerChar; k++) {
      const level = ((value >> k) & 1) === 1;
      if (level) ones += 1;
      levels.push(level);
    }
    if (usart.parityEnabled) levels.push(usart.parityOdd ? ones % 2 === 0 : ones % 2 === 1);
    for (const level of levels) {
      this.schedule({ at, pin: tx.spec.id, level });
      at += bit;
    }
    this.schedule({ at, pin: tx.spec.id, level: null });
  }

  private schedule(level: TimedLevel): void {
    const index = this.levels.findIndex((other) => other.at > level.at);
    if (index < 0) this.levels.push(level);
    else this.levels.splice(index, 0, level);
  }

  /** Decodes what arrives on RX, from the true times of its edges. */
  private receive(machine: Machine, event: InputEvent): void {
    const { usart } = machine;
    if (!usart.rxEnable) {
      this.rx = null;
      return;
    }
    if (this.rx === null) {
      if (event.level) return;
      this.rx = { start: event.time, history: [{ time: event.time, level: false }] };
      return;
    }
    this.rx.history.push({ time: event.time, level: event.level });
  }

  /** Finishes a received character once its stop bit is due. */
  private finishReceive(machine: Machine, now: number): void {
    const rx = this.rx;
    if (rx === null) return;
    const { usart } = machine;
    const bit = 1 / usart.baudRate;
    const bits = usart.bitsPerChar + (usart.parityEnabled ? 1 : 0);
    const stopAt = rx.start + (bits + 1.5) * bit;
    if (now + EPS < stopAt) return;
    const levelAt = (time: number): boolean => {
      let level = true;
      for (const edge of rx.history) {
        if (edge.time > time + EPS) break;
        level = edge.level;
      }
      return level;
    };
    let value = 0;
    for (let k = 0; k < usart.bitsPerChar; k++) {
      if (levelAt(rx.start + (k + 1.5) * bit)) value |= 1 << k;
    }
    const last = rx.history[rx.history.length - 1];
    this.rx = null;
    // A framing error (stop bit low) loses the character, as the real USART flags it.
    if (levelAt(stopAt)) usart.writeByte(value, true);
    // A start bit that began before we looked again.
    if (last !== undefined && !last.level && last.time > stopAt) {
      this.rx = { start: last.time, history: [{ time: last.time, level: false }] };
    }
  }

  private rxDue(): number {
    const machine = this.machine;
    if (this.rx === null || machine === null) return Infinity;
    const { usart } = machine;
    return (
      this.rx.start + (usart.bitsPerChar + (usart.parityEnabled ? 1 : 0) + 1.5) / usart.baudRate
    );
  }

  /** An SPI byte: to the device selected on the bus, or clocked out on the pins. */
  private spiByte(machine: Machine, value: number): void {
    const core = AVR_CORES[this.descriptor.core];
    const sck = this.pinAt.get(core.spi.sck);
    const mosi = this.pinAt.get(core.spi.mosi);
    const miso = this.pinAt.get(core.spi.miso);
    const { spi, cpu } = machine;
    const targets =
      sck === undefined
        ? []
        : this.bus
            .spi()
            .filter(
              (target) =>
                target.selected &&
                target.sck === sck.spec.node &&
                (target.mosi === null || target.mosi === mosi?.spec.node),
            );
    if (targets.length > 0) {
      const time = this.cpuTime;
      this.requestBus(async () => {
        let received = 0xff;
        for (const target of targets) {
          const answer = await target.transfer(value, time);
          if (target.miso === miso?.spec.node) received = answer;
        }
        cpu.addClockEvent(() => {
          spi.completeTransfer(received);
        }, spi.transferCycles);
      });
      return;
    }
    // No byte-level device: the clock and data go out on the wires. What a part answers
    // through its own pins is read as MISO stands when the byte starts (D106).
    const misoLevel = miso?.element.level ?? true;
    cpu.addClockEvent(() => {
      spi.completeTransfer(misoLevel ? 0xff : 0x00);
    }, spi.transferCycles);
    if (sck === undefined || mosi === undefined || (sck.lonely && mosi.lonely)) return;
    const half = 1 / spi.spiFrequency / 2;
    const idle = spi.spiMode >= 2;
    const lateSample = spi.spiMode % 2 === 1;
    let at = Math.max(this.cpuTime, this.solver?.time ?? 0);
    for (let k = 0; k < 8; k++) {
      const shift = spi.dataOrder === 'msbFirst' ? 7 - k : k;
      const level = ((value >> shift) & 1) === 1;
      if (lateSample) {
        this.schedule({ at, pin: sck.spec.id, level: !idle });
        this.schedule({ at, pin: mosi.spec.id, level });
      } else {
        this.schedule({ at, pin: mosi.spec.id, level });
        this.schedule({ at: at + half, pin: sck.spec.id, level: !idle });
      }
      this.schedule({ at: at + (lateSample ? half : 2 * half), pin: sck.spec.id, level: idle });
      at += 2 * half;
    }
    this.schedule({ at, pin: sck.spec.id, level: null });
    this.schedule({ at, pin: mosi.spec.id, level: null });
  }

  private requestBus(job: () => Promise<void>): void {
    this.busJob = job;
    this.halt = true;
  }

  /** The TWI talks to the I2C devices of scripted parts on the same SDA and SCL nets. */
  private connectTwi(machine: Machine): void {
    const core = AVR_CORES[this.descriptor.core];
    const sda = this.pinAt.get(core.twi.sda);
    const scl = this.pinAt.get(core.twi.scl);
    const { twi, cpu } = machine;
    const bitCycles = (): number =>
      Math.max(1, Math.round(this.descriptor.clockHz / Math.max(twi.sclFrequency, 1)));
    const later = (done: () => void, bits: number): void => {
      cpu.addClockEvent(done, bits * bitCycles());
    };
    const targets = (): readonly I2cTarget[] =>
      sda === undefined || scl === undefined
        ? []
        : this.bus
            .i2c()
            .filter((target) => target.sda === sda.spec.node && target.scl === scl.spec.node);
    twi.eventHandler = {
      start: () => {
        const time = this.cpuTime;
        const linesOk = (sda?.element.level ?? false) && (scl?.element.level ?? false);
        const found = linesOk ? targets() : [];
        if (!linesOk) this.lineLow(sda, scl, time);
        this.i2c = { targets: found, linesOk };
        this.requestBus(async () => {
          for (const target of found) await target.start(time);
          later(() => {
            twi.completeStart();
          }, 1);
        });
      },
      stop: () => {
        const time = this.cpuTime;
        const found = this.i2c?.targets ?? [];
        this.i2c = null;
        this.requestBus(async () => {
          for (const target of found) await target.stop(time);
          later(() => {
            twi.completeStop();
          }, 1);
        });
      },
      connectToSlave: (address, write) => {
        let ack = false;
        for (const target of this.i2c?.targets ?? []) {
          if (target.select(address, !write)) ack = true;
        }
        later(() => {
          twi.completeConnect(ack);
        }, 9);
      },
      writeByte: (value) => {
        let ack = false;
        for (const target of this.i2c?.targets ?? []) if (target.write(value)) ack = true;
        later(() => {
          twi.completeWrite(ack);
        }, 9);
      },
      readByte: () => {
        const time = this.cpuTime;
        const found = this.i2c?.targets ?? [];
        this.requestBus(async () => {
          // Devices that are not addressed let SDA go: the wired-AND of the others is read.
          let value = 0xff;
          for (const target of found) value &= await target.read(time);
          later(() => {
            twi.completeRead(value);
          }, 9);
        });
      },
    };
  }

  private lineLow(sda: LivePin | undefined, scl: LivePin | undefined, time: number): void {
    const low = [sda, scl].filter((pin) => pin !== undefined && !pin.element.level);
    const names = low.map((pin) => pin?.spec.id ?? '').join(' and ');
    const lines =
      low.length === 0 ? 'The I2C pins are' : `${names} ${low.length === 1 ? 'is' : 'are'}`;
    this.raise(
      createIssue({
        ruleId: MCU_RULES.i2cLine,
        severity: 'warning',
        phase: 'runtime',
        title: `The I2C bus of ${this.instanceId} is held low`,
        explanation: `At t = ${time.toPrecision(4)} s the program of ${this.instanceId} started an I2C transfer, but ${lines} low while the bus should be idle (high). No device can answer. An I2C line needs a pull-up resistor to the supply and must not be shorted to ground.`,
        suggestion:
          'Add 4.7 kΩ pull-up resistors from SDA and SCL to the supply, or check that no part holds a line low.',
        parts: [this.instanceId],
      }),
    );
  }

  // ----- the co-simulation ----------------------------------------------------------------

  async start(solver: Solver): Promise<boolean> {
    this.solver = solver;
    // Nothing to load: the program is in flash already. Awaited for the interface's sake.
    await Promise.resolve();
    if (this.started) return !this.dead;
    this.started = true;
    if (this.program === undefined) {
      this.raise(
        createIssue({
          ruleId: MCU_RULES.noProgram,
          severity: 'info',
          phase: 'runtime',
          title: `${this.instanceId} has no program`,
          explanation: `${this.instanceId} is powered but has no program to run, so its pins are left as inputs.`,
          suggestion: 'Build the sketch in the Code tab, or upload a compiled .hex file.',
          parts: [this.instanceId],
        }),
      );
      return true;
    }
    this.checkPower(solver.time);
    return true;
  }

  /** Holds the chip in reset while its supply is low or a reset pin is pulled low. */
  private checkPower(now: number): void {
    if (this.program === undefined || this.dead) return;
    const supply = this.supplyVoltage();
    const core = AVR_CORES[this.descriptor.core];
    const reset =
      supply < core.brownOut ||
      this.descriptor.reset.some((node) => this.voltage(node) < 0.3 * supply);
    if (reset) {
      if (!this.held || this.machine !== null) {
        this.held = true;
        this.machine = null;
        this.levels = [];
        this.rx = null;
        this.i2c = null;
        this.busJob = null;
        for (const pin of this.pins.values()) pin.override = null;
        this.syncPins();
      }
      this.pollAt = now + RESET_POLL;
      return;
    }
    this.pollAt = Infinity;
    if (this.machine === null) {
      this.held = false;
      this.machine = this.build(now);
      for (const pin of this.pins.values()) {
        this.machine.ports[pin.spec.port].setPin(pin.spec.bit, pin.element.level);
      }
      this.inputs = [];
      this.syncPins();
    }
  }

  /** Starts the program again from its first instruction, as the board's reset button does. */
  reset(): void {
    if (this.solver === null || this.program === undefined || this.dead) return;
    this.machine = null;
    this.held = false;
    this.levels = [];
    this.rx = null;
    this.i2c = null;
    this.busJob = null;
    this.outputPending = false;
    this.settleAt = -Infinity;
    for (const pin of this.pins.values()) pin.override = null;
    this.checkPower(this.solver.time);
  }

  stop(): void {
    this.dead = true;
    this.machine = null;
    this.levels = [];
    this.busJob = null;
    for (const pin of this.pins.values()) {
      pin.element.release();
      pin.applied = 'released';
    }
  }

  restart(): void {
    this.stop();
    this.dead = false;
    this.started = false;
    this.held = false;
    this.pollAt = Infinity;
    this.outputPending = false;
    this.settleAt = -Infinity;
    this.inputs = [];
    this.rx = null;
    this.i2c = null;
    this.serialOut = [];
    this.serialIn = [];
    this.issueById.clear();
    this.eeprom = new EEPROMMemoryBackend(AVR_CORES[this.descriptor.core].eepromBytes);
    for (const pin of this.pins.values()) {
      pin.override = null;
      pin.element.setMode('hi_z');
    }
  }

  /** A program board has no controls: what it does is up to its program. */
  setControl(): void {
    // Nothing to set.
  }

  /** Text the program sent on its serial port since the last call. */
  takeSerial(): string {
    if (this.serialOut.length === 0) return '';
    const bytes = this.serialOut;
    this.serialOut = [];
    return String.fromCharCode(...bytes);
  }

  /** Text typed into the Serial Monitor: it arrives on the USART one character at a time. */
  sendSerial(text: string): void {
    for (let k = 0; k < text.length; k++) this.serialIn.push(text.charCodeAt(k) & 0xff);
  }

  nextBreakpoint(): number {
    if (this.dead) return Infinity;
    let next = Math.min(this.levels[0]?.at ?? Infinity, this.pollAt, this.rxDue());
    if (this.running) next = Math.min(next, Math.max(this.cpuTime, this.settleAt));
    return next;
  }

  hasWork(time: number): boolean {
    if (this.dead || !this.started) return false;
    return this.inputs.length > 0 || this.nextBreakpoint() <= time + EPS;
  }

  async process(solver: Solver, limit = Infinity): Promise<void> {
    this.solver = solver;
    const now = solver.time;
    if (this.dead) return;
    this.checkPower(now);
    const inputs = this.inputs;
    this.inputs = [];
    const machine = this.machine;
    if (machine === null || this.held) return;
    const rxPin = AVR_CORES[this.descriptor.core].usart.rx;
    for (const event of inputs) {
      const pin = this.pins.get(event.pin);
      if (pin === undefined) continue;
      machine.ports[pin.spec.port].setPin(pin.spec.bit, event.level);
      if (`P${pin.spec.port}${String(pin.spec.bit)}` === rxPin) this.receive(machine, event);
    }
    this.finishReceive(machine, now);
    const overridden = new Set<LivePin>();
    while ((this.levels[0]?.at ?? Infinity) <= now + EPS) {
      const level = this.levels.shift();
      const pin = level === undefined ? undefined : this.pins.get(level.pin);
      if (level === undefined || pin === undefined) continue;
      pin.override = level.level;
      overridden.add(pin);
    }
    // Only those pins: another may have a change the circuit has not reached yet.
    if (overridden.size > 0) this.syncPins(overridden);
    const waiting = this.serialIn[0];
    if (waiting !== undefined && machine.usart.writeByte(waiting) === true) this.serialIn.shift();

    const quantumEnd = Math.min(now + QUANTUM, limit);
    for (;;) {
      if (machine !== this.machine) return;
      if (this.outputPending && this.cpuTime <= now + EPS) {
        this.outputPending = false;
        this.syncPins();
        this.settleAt = now + 1 / this.descriptor.clockHz;
      }
      const job = this.busJob;
      if (job !== null) {
        this.busJob = null;
        await job();
        continue;
      }
      if (this.outputPending || now + EPS < this.settleAt) return;
      if (this.cpuTime > now + EPS) {
        // Pins with nothing else on their net follow at leisure.
        this.syncPins();
        return;
      }
      // At least one instruction, so that time goes on even when another part's moment is now.
      const until = Math.max(this.cyclesAt(machine, quantumEnd), machine.cpu.cycles + 1);
      this.execute(machine, until);
    }
  }
}
