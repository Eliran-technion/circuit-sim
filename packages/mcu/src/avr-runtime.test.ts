import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  Circuit,
  Diode,
  MnaSolver,
  Resistor,
  Switch,
  VoltageSource,
  type CircuitElement,
} from '@circuit-sim/core';
import type { BusDirectory, I2cTarget } from '@circuit-sim/parts';
import { AvrRuntime } from './avr-runtime.ts';
import { parsePortPin, type AvrBoardDescriptor, type BoardPinSpec } from './board.ts';
import { HexError, parseIntelHex } from './intel-hex.ts';

const FIRMWARE = fileURLToPath(new URL('../../../e2e/fixtures/firmware/', import.meta.url));

function program(name: string): Uint8Array {
  return parseIntelHex(readFileSync(`${FIRMWARE}${name}/${name}.hex`, 'utf8'), 32 * 1024).bytes;
}

/** The Uno's pins that the tests use, named after their header labels. */
const UNO: Readonly<Record<string, string>> = {
  D0: 'PD0',
  D1: 'PD1',
  D2: 'PD2',
  D9: 'PB1',
  D13: 'PB5',
  A0: 'PC0',
  A4: 'PC4',
  A5: 'PC5',
};

function uno(): AvrBoardDescriptor {
  const pins: BoardPinSpec[] = Object.entries(UNO).map(([id, chip]) => {
    const portPin = parsePortPin(chip);
    if (portPin === undefined) throw new Error(chip);
    return {
      id,
      node: id,
      supply: 'vcc',
      ground: '0',
      reference: 'vcc',
      vil: 0.3,
      vih: 0.6,
      fractional: true,
      rOut: 25,
      ...portPin,
      ...(portPin.port === 'C' ? { adc: portPin.bit } : {}),
    };
  });
  return {
    instanceId: 'U1',
    core: 'avr-atmega328p',
    clockHz: 16e6,
    pins,
    analogPins: [],
    supply: 'vcc',
    ground: '0',
    reset: [],
  };
}

const NO_BUS: BusDirectory = { i2c: () => [], spi: () => [] };

interface Bench {
  runtime: AvrRuntime;
  solver: MnaSolver;
  run: (until: number, each?: () => void) => Promise<void>;
}

async function bench(
  name: string,
  extra: readonly CircuitElement[],
  bus: BusDirectory = NO_BUS,
  lonely: readonly string[] = [],
): Promise<Bench> {
  const circuit = new Circuit();
  circuit.add(new VoltageSource('usb', ['vcc', '0'], { v: 5 }));
  const runtime = new AvrRuntime(uno(), program(name), bus, new Set(lonely));
  for (const { element } of runtime.pinElements) circuit.add(element);
  for (const element of extra) circuit.add(element);
  const solver = new MnaSolver(circuit, { dtMin: 1e-9 });
  expect(solver.solveDc()).toBe(true);
  await runtime.start(solver);
  return {
    runtime,
    solver,
    run: async (until, each) => {
      while (solver.time < until - 1e-12) {
        while (runtime.hasWork(solver.time)) await runtime.process(solver);
        const stop = Math.min(runtime.nextBreakpoint(), until);
        expect(solver.step(stop > solver.time ? stop : until)).toBe(true);
        each?.();
      }
    },
  };
}

/** Times a node crosses 2.5 V, with the direction. */
function edges(
  solver: MnaSolver,
  node: string,
): { rising: number[]; falling: number[]; watch: () => void } {
  const rising: number[] = [];
  const falling: number[] = [];
  let high = solver.voltage(node) > 2.5;
  return {
    rising,
    falling,
    watch: () => {
      const now = solver.voltage(node) > 2.5;
      if (now !== high) (now ? rising : falling).push(solver.time);
      high = now;
    },
  };
}

describe('Intel HEX', () => {
  it('reads a program built by arduino-cli', () => {
    const image = parseIntelHex(readFileSync(`${FIRMWARE}blink/blink.hex`, 'utf8'), 32 * 1024);
    expect(image.size).toBe(1966);
    // The reset vector: a JMP (0x940C) to the start-up code.
    expect((image.bytes[1] ?? 0) * 256 + (image.bytes[0] ?? 0)).toBe(0x940c);
    expect(image.bytes[image.size]).toBe(0xff);
  });

  it('names the line of a damaged record', () => {
    const text = ':0400000001020304F2\n:0400040001020304EF\n:00000001FF\n';
    expect(() => parseIntelHex(text, 1024)).toThrow(HexError);
    expect(() => parseIntelHex(text, 1024)).toThrow(/^line 2: the checksum/);
  });

  it('refuses what is not a hex file and a program too large', () => {
    expect(() => parseIntelHex('hello\n', 1024)).toThrow(/line 1: a record starts with ":"/);
    expect(() => parseIntelHex(':0400000001020304F2\n', 1024)).toThrow(/without its end-of-file/);
    expect(() => parseIntelHex(':0400000001020304F2\n:00000001FF\n', 2)).toThrow(
      /past the 2 bytes/,
    );
    expect(parseIntelHex(':0400000001020304F2\n:00000001FF\n', 8).size).toBe(4);
  });
});

describe('an ATmega328P in the circuit', () => {
  it('runs Blink: D13 drives an LED for 250 ms in every 500 ms, and says so on Serial', async () => {
    const { runtime, solver, run } = await bench('blink', [
      new Resistor('R1', ['D13', 'a'], { r: 220 }),
      new Diode('LED1', ['a', '0'], { is: 1e-20, n: 1.6, rs: 5 }),
    ]);
    const d13 = edges(solver, 'D13');
    let peak = 0;
    await run(1.3, () => {
      d13.watch();
      peak = Math.max(peak, (solver.voltage('D13') - solver.voltage('a')) / 220);
    });
    expect(d13.rising.length).toBeGreaterThanOrEqual(2);
    const [rise1 = 0, rise2 = 0] = d13.rising;
    const fall = d13.falling.find((time) => time > rise1) ?? 0;
    expect(rise2 - rise1).toBeCloseTo(0.5, 2);
    expect(fall - rise1).toBeCloseTo(0.25, 2);
    // A real output into an LED: about 13 mA through 220 Ω.
    expect(peak).toBeGreaterThan(0.01);
    expect(peak).toBeLessThan(0.02);
    expect(runtime.takeSerial()).toBe('blink started\r\n');
    expect(runtime.takeSerial()).toBe('');
  });

  it('runs the debounce sketch: one toggle per press, bounces ignored', async () => {
    const button = new Switch('SW1', ['D2', '0'], { ron: 0.05 });
    const { runtime, solver, run } = await bench('debounce', [button]);
    await run(0.1);
    expect(runtime.takeSerial()).toBe('debounce ready\r\n');
    expect(solver.voltage('D2')).toBeGreaterThan(4.5); // the internal pull-up
    // A press that bounces for 5 ms, then holds.
    for (const [at, closed] of [
      [0.2, true],
      [0.201, false],
      [0.203, true],
      [0.204, false],
      [0.205, true],
    ] as const) {
      await run(at);
      button.setClosed(closed);
    }
    await run(0.4);
    expect(solver.voltage('D13')).toBeGreaterThan(4.5);
    button.setClosed(false);
    await run(0.6);
    button.setClosed(true);
    await run(0.8);
    expect(solver.voltage('D13')).toBeLessThan(0.5);
    expect(runtime.takeSerial()).toBe('presses: 1\r\npresses: 2\r\n');
  });

  it('runs analogRead: the true voltage on A0 is read, and sets the PWM on D9', async () => {
    const { runtime, solver, run } = await bench('analog_pot', [
      new Resistor('top', ['vcc', 'A0'], { r: 7000 }),
      new Resistor('bottom', ['A0', '0'], { r: 3000 }),
    ]);
    const d9 = edges(solver, 'D9');
    await run(0.25, d9.watch);
    // 3/10 of 5 V: 1.5 V of 5 V reference is 307.
    const readings = runtime
      .takeSerial()
      .split('\r\n')
      .filter((line) => line.startsWith('A0 = '))
      .map((line) => Number(line.slice(5)));
    expect(readings.length).toBeGreaterThanOrEqual(2);
    for (const value of readings) expect(value).toBe(307);
    // analogWrite(9, 76): Timer1 phase-correct PWM at 490 Hz, duty 76/255.
    const [r1 = 0, r2 = 0] = d9.rising.slice(-3);
    const fall = d9.falling.find((time) => time > r1) ?? 0;
    expect(1 / (r2 - r1)).toBeCloseTo(490.2, 0);
    expect((fall - r1) / (r2 - r1)).toBeCloseTo(76 / 255, 2);
  });

  it('runs the servo sweep: a 50 Hz pulse on D9 whose width follows the angle', async () => {
    const { runtime, solver, run } = await bench('servo_sweep', [
      new Resistor('load', ['D9', '0'], { r: 10e3 }),
    ]);
    const d9 = edges(solver, 'D9');
    await run(0.6, d9.watch);
    const widths = d9.rising
      .map((rise) => (d9.falling.find((time) => time > rise) ?? Number.NaN) - rise)
      .filter((width) => !Number.isNaN(width));
    const periods = d9.rising.slice(1).map((rise, k) => rise - (d9.rising[k] ?? 0));
    for (const period of periods.slice(2)) expect(period).toBeCloseTo(0.02, 3);
    // The Servo library: 544 µs at 0°, 2400 µs at 180°, so 10° is 103.1 µs more. Its
    // first pulse comes a refresh period after the timer first wraps (52.8 ms), at 10°.
    const step = (2400 - 544) / 18;
    expect(widths.length).toBeGreaterThan(20);
    for (const width of widths) {
      const tens = Math.round((width * 1e6 - 544) / step);
      expect(Math.abs(width * 1e6 - (544 + tens * step))).toBeLessThan(3);
    }
    expect((d9.rising[0] ?? 0) * 1e3).toBeCloseTo(52.9, 0);
    expect((widths[0] ?? 0) * 1e6).toBeCloseTo(544 + step, -1);
    expect(Math.max(...widths)).toBeGreaterThan(widths[0] ?? 0);
    const angles = runtime
      .takeSerial()
      .split('\r\n')
      .filter((line) => line.startsWith('angle '));
    expect(angles.slice(0, 3)).toEqual(['angle 0', 'angle 10', 'angle 20']);
  });

  it('talks I2C to a device on A4/A5 byte by byte, and NACKs when nobody answers', async () => {
    const written: number[][] = [];
    let current: number[] = [];
    let selected = false;
    const oled: I2cTarget = {
      instanceId: 'OLED1',
      address: 0x3c,
      sda: 'A4',
      scl: 'A5',
      start: () => {
        if (current.length > 0) written.push(current);
        current = [];
        return Promise.resolve();
      },
      select: (address) => (selected = address === 0x3c),
      write: (byte) => {
        if (selected) current.push(byte);
        return selected;
      },
      read: () => Promise.resolve(0xff),
      stop: () => {
        if (current.length > 0) written.push(current);
        current = [];
        return Promise.resolve();
      },
    };
    const { runtime, run } = await bench('oled', [], { i2c: () => [oled], spi: () => [] });
    await run(0.15);
    expect(runtime.takeSerial()).toContain('oled found\r\n');
    // The init sequence, one command a transfer, then the first rows of pixels.
    expect(written.slice(0, 3)).toEqual([
      [0x00, 0xae],
      [0x00, 0xd5],
      [0x00, 0x80],
    ]);
    const data = written.filter((bytes) => bytes[0] === 0x40);
    expect(data.length).toBeGreaterThan(0);
    expect(data[0]?.slice(1, 4)).toEqual([0xff, 0x01, 0x01]);

    const alone = await bench('oled', []);
    await alone.run(0.05);
    expect(alone.runtime.takeSerial()).toContain('oled missing\r\n');
  });

  it('sends TX as real levels and takes what the Serial Monitor sends', async () => {
    const { runtime, solver, run } = await bench('blink', [
      new Resistor('rx', ['D1', '0'], { r: 100e3 }),
    ]);
    const tx = edges(solver, 'D1');
    await run(0.03, tx.watch);
    // "blink started\r\n": 15 characters of 10 bits at 9600 baud.
    expect(tx.falling.length).toBeGreaterThan(15);
    const first = tx.falling[0] ?? 0;
    const last = tx.rising[tx.rising.length - 1] ?? 0;
    expect(last - first).toBeGreaterThan(14 * (10 / 9600));
    expect(last - first).toBeLessThan(15 * (10 / 9600));
    runtime.sendSerial('x');
    await run(0.04);
    expect(solver.voltage('D1')).toBeGreaterThan(4.9);
  });

  it('holds the chip in reset without power, and starts it again when power returns', async () => {
    const circuit = new Circuit();
    const usb = new Switch('usb-switch', ['usb', 'vcc'], { ron: 0.01, closed: true });
    circuit.add(new VoltageSource('usb', ['usb', '0'], { v: 5 }));
    circuit.add(usb);
    circuit.add(new Resistor('load', ['vcc', '0'], { r: 1000 }));
    const runtime = new AvrRuntime(uno(), program('blink'), NO_BUS);
    for (const { element } of runtime.pinElements) circuit.add(element);
    circuit.add(new Resistor('R1', ['D13', '0'], { r: 1000 }));
    const solver = new MnaSolver(circuit, { dtMin: 1e-9 });
    solver.solveDc();
    await runtime.start(solver);
    const step = async (until: number): Promise<void> => {
      while (solver.time < until - 1e-12) {
        while (runtime.hasWork(solver.time)) await runtime.process(solver);
        solver.step(Math.min(runtime.nextBreakpoint(), until));
      }
    };
    await step(0.1);
    expect(runtime.running).toBe(true);
    expect(solver.voltage('D13')).toBeGreaterThan(4.5);
    usb.setClosed(false);
    await step(0.2);
    expect(runtime.running).toBe(false);
    usb.setClosed(true);
    await step(0.21);
    expect(runtime.running).toBe(true);
    await step(0.3);
    expect(runtime.takeSerial()).toBe('blink started\r\nblink started\r\n');
  });

  it('says when it has no program, and leaves its pins as inputs', async () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('usb', ['vcc', '0'], { v: 5 }));
    const runtime = new AvrRuntime(uno(), undefined, NO_BUS);
    for (const { element } of runtime.pinElements) circuit.add(element);
    circuit.add(new Resistor('up', ['vcc', 'D13'], { r: 10e3 }));
    const solver = new MnaSolver(circuit, { dtMin: 1e-9 });
    solver.solveDc();
    await runtime.start(solver);
    expect(runtime.issues.map((issue) => issue.ruleId)).toEqual(['MCU-NO-PROGRAM']);
    expect(runtime.nextBreakpoint()).toBe(Infinity);
    solver.advanceTo(0.01);
    expect(solver.voltage('D13')).toBeGreaterThan(4.99);
  });
});
