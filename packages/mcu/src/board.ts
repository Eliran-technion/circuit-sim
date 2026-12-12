import { GROUND, type NodeName } from '@circuit-sim/core';
import type { LoadedPart } from '@circuit-sim/parts';

/** The I/O ports of an ATmega328P. */
export type Port = 'B' | 'C' | 'D';

/** A board pin wired to a port pin of the chip. */
export interface BoardPinSpec {
  readonly id: string;
  readonly node: NodeName;
  /** What the pin drives from and measures against: the chip's supply and ground. */
  readonly supply: NodeName;
  readonly ground: NodeName;
  /** The node fractional thresholds are fractions of. */
  readonly reference: NodeName;
  readonly vil: number;
  readonly vih: number;
  readonly fractional: boolean;
  readonly rOut: number;
  readonly port: Port;
  readonly bit: number;
  /** The ADC channel of the pin, when it is also an analog input (PC0…PC5). */
  readonly adc?: number;
}

/** A board pin that is an analog input only (ADC6, ADC7 of the TQFP package). */
export interface AnalogPinSpec {
  readonly id: string;
  readonly node: NodeName;
  readonly channel: number;
}

/** Everything the emulation of one board needs to know about where it sits in the circuit. */
export interface AvrBoardDescriptor {
  readonly instanceId: string;
  readonly core: AvrCore;
  readonly clockHz: number;
  readonly pins: readonly BoardPinSpec[];
  readonly analogPins: readonly AnalogPinSpec[];
  /** The chip's supply (AVCC too) and ground. */
  readonly supply: NodeName;
  readonly ground: NodeName;
  /** The AREF pin's node, when the board brings it out. */
  readonly aref?: NodeName;
  /** The nodes of the reset pins: the chip is held in reset while any of them is low. */
  readonly reset: readonly NodeName[];
}

/** The chips this build emulates, with the facts about each that are not in a part file. */
export const AVR_CORES = {
  'avr-atmega328p': {
    flashBytes: 32 * 1024,
    sramBytes: 2048,
    eepromBytes: 1024,
    /** The pins the TWI, SPI and USART take over while they are enabled. */
    twi: { sda: 'PC4', scl: 'PC5' },
    spi: { mosi: 'PB3', miso: 'PB4', sck: 'PB5' },
    usart: { rx: 'PD0', tx: 'PD1' },
    /** Below this supply the brown-out detector holds the chip in reset (BODLEVEL 2.7 V). */
    brownOut: 2.7,
  },
} as const;

export type AvrCore = keyof typeof AVR_CORES;

export function isAvrCore(core: string): core is AvrCore {
  return Object.hasOwn(AVR_CORES, core);
}

const PORT_PIN = /^P([BCD])([0-7])$/;
const ADC_PIN = /^ADC([0-7])$/;

/** The port and bit a `pinMap` entry names, e.g. "PB5" → B, 5. */
export function parsePortPin(name: string): { port: Port; bit: number } | undefined {
  const match = PORT_PIN.exec(name);
  if (match === null) return undefined;
  return { port: match[1] as Port, bit: Number(match[2]) };
}

/** True when a `pinMap` entry names something this core has. */
export function knownChipPin(name: string): boolean {
  return PORT_PIN.test(name) || ADC_PIN.test(name);
}

/**
 * How a board's part file becomes an emulated chip in the circuit: each pin of its
 * `pinMap` is a port pin or an analog input; the chip runs from the node its pins' logic
 * levels are relative to (the board's 5 V or 3.3 V rail).
 */
export function describeAvrBoard(
  part: LoadedPart,
  options: { readonly instanceId: string; readonly nodeOf: (pinId: string) => NodeName },
): AvrBoardDescriptor | undefined {
  const { definition } = part;
  const model = definition.model;
  if (model.kind !== 'mcu' || !isAvrCore(model.core)) return undefined;
  const groundPin = definition.pins.find((pin) => pin.type === 'ground');
  const ground = groundPin === undefined ? GROUND : options.nodeOf(groundPin.id);
  const railPin =
    definition.pins.find((pin) => pin.logic?.relativeTo !== undefined)?.logic?.relativeTo ??
    definition.pins.find((pin) => pin.type === 'power_out')?.id;
  const supply = railPin === undefined ? ground : options.nodeOf(railPin);
  const pins: BoardPinSpec[] = [];
  const analogPins: AnalogPinSpec[] = [];
  for (const [pinId, chipPin] of Object.entries(model.pinMap)) {
    const pin = definition.pins.find((candidate) => candidate.id === pinId);
    if (pin === undefined) continue;
    const node = options.nodeOf(pinId);
    const portPin = parsePortPin(chipPin);
    if (portPin !== undefined) {
      const logic = pin.logic;
      const absolute = logic?.vil !== undefined && logic.vih !== undefined;
      pins.push({
        id: pinId,
        node,
        supply,
        ground,
        reference: logic?.relativeTo === undefined ? supply : options.nodeOf(logic.relativeTo),
        vil: absolute ? (logic.vil ?? 0) : 0.3,
        vih: absolute ? (logic.vih ?? 0) : 0.6,
        fractional: !absolute || logic.relativeTo !== undefined,
        rOut: logic?.rOut ?? 25,
        ...portPin,
        ...(portPin.port === 'C' && portPin.bit <= 5 ? { adc: portPin.bit } : {}),
      });
      continue;
    }
    const adc = ADC_PIN.exec(chipPin);
    if (adc !== null) analogPins.push({ id: pinId, node, channel: Number(adc[1]) });
  }
  const aref = definition.pins.find((pin) => pin.id === 'AREF');
  const reset = definition.pins
    .filter((pin) => pin.type === 'input' && /^(RST|RESET)/.test(pin.id))
    .map((pin) => options.nodeOf(pin.id));
  return {
    instanceId: options.instanceId,
    core: model.core,
    clockHz: model.clockHz,
    pins,
    analogPins,
    supply,
    ground,
    ...(aref === undefined ? {} : { aref: options.nodeOf(aref.id) }),
    reset: [...new Set(reset)],
  };
}

// ----- any board: its pins, for the pin panel and scripted mode ----------------------------

/** A pin of any board that a program, the pin panel or a scripted sketch drives or reads. */
export interface BoardPin {
  readonly id: string;
  /** What the `pinMap` calls it on the chip: "PB5", "ADC6", "GPIO34". */
  readonly chipPin: string;
  readonly node: NodeName;
  readonly supply: NodeName;
  readonly ground: NodeName;
  readonly reference: NodeName;
  readonly vil: number;
  readonly vih: number;
  readonly fractional: boolean;
  readonly rOut: number;
  /** No output driver: an input-only GPIO, or an analog input. */
  readonly inputOnly: boolean;
  /** True when the chip can measure its voltage. */
  readonly adc: boolean;
  /** The pull the chip puts on the pin while it is reset (the strapping pins). */
  readonly resetPull?: 'up' | 'down';
  /** The number a sketch knows the pin by: 13 for D13, 14 for A0, 34 for GPIO34. */
  readonly number?: number;
}

export interface BoardPins {
  readonly instanceId: string;
  readonly pins: readonly BoardPin[];
  readonly ground: NodeName;
  /** The logic supply of the chip. */
  readonly supply: NodeName;
  readonly adcBits: number;
  /** What a full-scale ADC reading is: a node (AVCC) or a fixed voltage. */
  readonly adcReference: NodeName | number;
  /** Internal pull-up and pull-down resistance, Ω. */
  readonly pullOhms: number;
}

/** What the chips of the boards are, where a part file does not say: ADC, pulls at reset. */
const CHIP_FACTS: Readonly<
  Record<
    string,
    {
      adcBits: number;
      adcFullScale?: number;
      pullOhms: number;
      resetPulls?: Readonly<Record<string, 'up' | 'down'>>;
    }
  >
> = {
  'avr-atmega328p': { adcBits: 10, pullOhms: 35e3 },
  // ESP32: 12-bit ADC read here as ideal over 0–3.3 V (the real one, at 11 dB, is not linear
  // near its ends); 45 kΩ pulls; the strapping pins' pulls at reset (datasheet 2.4).
  esp32: {
    adcBits: 12,
    adcFullScale: 3.3,
    pullOhms: 45e3,
    resetPulls: { GPIO0: 'up', GPIO2: 'down', GPIO5: 'up', GPIO12: 'down', GPIO15: 'up' },
  },
};

/** The sketch number of a board pin: GPIOn is n; on the Arduino boards Dn is n, An is 14 + n. */
function sketchNumber(id: string, chipPin: string): number | undefined {
  const gpio = /^GPIO(\d+)$/.exec(chipPin);
  if (gpio !== null) return Number(gpio[1]);
  const digital = /^D(\d+)$/.exec(id);
  if (digital !== null) return Number(digital[1]);
  const analog = /^A(\d+)$/.exec(id);
  if (analog !== null) return 14 + Number(analog[1]);
  return undefined;
}

/** The pins of any `mcu` part, with what the chip can do on each. */
export function describeBoardPins(
  part: LoadedPart,
  options: { readonly instanceId: string; readonly nodeOf: (pinId: string) => NodeName },
): BoardPins | undefined {
  const { definition } = part;
  const model = definition.model;
  if (model.kind !== 'mcu') return undefined;
  const facts = CHIP_FACTS[model.core] ?? { adcBits: 10, pullOhms: 40e3 };
  const groundPin = definition.pins.find((pin) => pin.type === 'ground');
  const ground = groundPin === undefined ? GROUND : options.nodeOf(groundPin.id);
  const railPin =
    definition.pins.find((pin) => pin.logic?.relativeTo !== undefined)?.logic?.relativeTo ??
    definition.pins.find((pin) => pin.type === 'power_out')?.id;
  const supply = railPin === undefined ? ground : options.nodeOf(railPin);
  const pins: BoardPin[] = [];
  for (const [pinId, chipPin] of Object.entries(model.pinMap)) {
    const pin = definition.pins.find((candidate) => candidate.id === pinId);
    if (pin === undefined) continue;
    const logic = pin.logic;
    const absolute = logic?.vil !== undefined && logic.vih !== undefined;
    const functions = (pin.functions ?? []).map((name) => name.toUpperCase());
    const number = sketchNumber(pinId, chipPin);
    const resetPull = facts.resetPulls?.[chipPin];
    pins.push({
      id: pinId,
      chipPin,
      node: options.nodeOf(pinId),
      supply,
      ground,
      reference: logic?.relativeTo === undefined ? supply : options.nodeOf(logic.relativeTo),
      vil: absolute ? (logic.vil ?? 0) : 0.3,
      vih: absolute ? (logic.vih ?? 0) : 0.7,
      fractional: !absolute || logic.relativeTo !== undefined,
      rOut: logic?.rOut ?? 25,
      inputOnly:
        pin.type === 'input' || pin.type === 'analog_in' || functions.includes('INPUT_ONLY'),
      adc: functions.includes('ADC') || pin.type === 'analog_in',
      ...(resetPull === undefined ? {} : { resetPull }),
      ...(number === undefined ? {} : { number }),
    });
  }
  return {
    instanceId: options.instanceId,
    pins,
    ground,
    supply,
    adcBits: facts.adcBits,
    adcReference: facts.adcFullScale ?? supply,
    pullOhms: facts.pullOhms,
  };
}
