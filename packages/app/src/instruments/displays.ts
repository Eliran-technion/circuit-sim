import {
  formatQuantity,
  type PartControl,
  type PartDefinition,
  type Scalar,
} from '@circuit-sim/parts';
import type { PartInstanceData, PartReading } from '@circuit-sim/sim';

/**
 * What the built-in instruments show on their displays (SPEC 13). The numbers are the
 * instrument's readouts as the simulation reported them; this only chooses which one
 * goes with the selected function and writes it as a display would. With no reading
 * (the circuit is not running) a display is blank, like that of an instrument without
 * power.
 */

/** One line of a display: the `id` of the text element of the drawing, and what it says. */
export interface DisplayLine {
  readonly id: string;
  readonly text: string;
}

export interface InstrumentDisplay {
  /** For the drawing: each text element and its content. */
  readonly lines: readonly DisplayLine[];
  /** The same in one line, for where there is no drawing to write into. */
  readonly summary: string;
}

const controlValue = (
  definition: PartDefinition,
  instance: PartInstanceData,
  id: string,
): Scalar | undefined =>
  instance.controlValues[id] ?? definition.controls?.find((control) => control.id === id)?.default;

/** What the function of the multimeter is called on its display, and in a menu. */
export const MULTIMETER_FUNCTIONS: Readonly<Record<string, string>> = {
  vdc: 'DC voltage',
  vac: 'AC voltage',
  adc: 'DC current',
  aac: 'AC current',
  ohm: 'Resistance',
  cont: 'Continuity',
  diode: 'Diode test',
};

const WAVEFORMS: Readonly<Record<string, string>> = {
  sine: 'Sine',
  square: 'Square',
  triangle: 'Triangle',
  pwm: 'PWM',
};

/** A resistance beyond this reads as an open circuit, Ω. */
const OPEN_OHMS = 5e7;
/** Below this the continuity test calls two points joined, Ω. */
const CONTINUITY_OHMS = 50;
/** A diode test that leaves this much on the terminals found no conducting diode, V. */
const DIODE_OPEN_VOLTS = 2.5;

/** A value with four significant digits, as a bench instrument shows it. */
function digits(value: number, unit: string): string {
  if (Math.abs(value) < 5e-7) return `0.000 ${unit}`;
  const [factor, prefix] =
    Math.abs(value) >= 1e6
      ? [1e6, 'M']
      : Math.abs(value) >= 1e3
        ? [1e3, 'k']
        : Math.abs(value) >= 1
          ? [1, '']
          : Math.abs(value) >= 1e-3
            ? [1e-3, 'm']
            : [1e-6, 'µ'];
  const scaled = value / factor;
  const decimals = Math.abs(scaled) >= 100 ? 1 : Math.abs(scaled) >= 10 ? 2 : 3;
  return `${scaled.toFixed(decimals)} ${prefix}${unit}`;
}

function multimeter(mode: Scalar | undefined, readouts: Readonly<Record<string, number>>): string {
  const read = (name: string): number => readouts[name] ?? 0;
  switch (mode) {
    case 'vac':
      return digits(read('vac'), 'V');
    case 'adc':
      return digits(read('adc'), 'A');
    case 'aac':
      return digits(read('aac'), 'A');
    case 'ohm':
      return read('ohms') > OPEN_OHMS ? 'OL' : digits(read('ohms'), 'Ω');
    case 'cont':
      return read('ohms') < CONTINUITY_OHMS ? `${digits(read('ohms'), 'Ω')} ●` : 'OPEN';
    case 'diode':
      return read('vf') > DIODE_OPEN_VOLTS ? 'OL' : digits(read('vf'), 'V');
    default:
      return digits(read('vdc'), 'V');
  }
}

/**
 * What an instrument's display shows now, or null for a part that is not one of the
 * built-in instruments. `reading` is the part's entry in the simulation's snapshot.
 */
export function instrumentDisplay(
  definition: PartDefinition,
  instance: PartInstanceData,
  reading: PartReading | undefined,
): InstrumentDisplay | null {
  if (definition.model.kind !== 'instrument') return null;
  const control = (id: string): Scalar | undefined => controlValue(definition, instance, id);
  const blank = (ids: readonly string[]): InstrumentDisplay => ({
    lines: ids.map((id) => ({ id, text: '' })),
    summary: '',
  });
  // Destroyed, or not running: nothing to show.
  const live = reading !== undefined && reading.damage?.state !== 'destroyed';

  switch (definition.model.instrument) {
    case 'power-supply': {
      const readouts = reading?.readouts;
      if (!live || readouts === undefined) return blank(['mode', 'volts', 'amps']);
      const volts = readouts.volts ?? 0;
      const amps = Math.max(0, readouts.amps ?? 0);
      const limit = Number(control('currentLimit') ?? 0);
      const mode = control('output') !== true ? 'OFF' : amps >= 0.995 * limit ? 'CC' : 'CV';
      const lines = [
        { id: 'mode', text: mode },
        { id: 'volts', text: `${Math.max(0, volts).toFixed(2)} V` },
        { id: 'amps', text: `${amps.toFixed(3)} A` },
      ];
      return { lines, summary: `${lines[1]?.text ?? ''}  ${lines[2]?.text ?? ''}  ${mode}` };
    }
    case 'signal-generator': {
      if (!live) return blank(['line1', 'line2']);
      if (control('output') !== true) {
        return {
          lines: [
            { id: 'line1', text: 'OFF' },
            { id: 'line2', text: '' },
          ],
          summary: 'OFF',
        };
      }
      const shape = WAVEFORMS[String(control('shape'))] ?? String(control('shape'));
      const line1 = formatQuantity(Number(control('frequency') ?? 0), 'Hz');
      const line2 = `${shape} ${formatQuantity(Number(control('amplitude') ?? 0), 'V')}p`;
      return {
        lines: [
          { id: 'line1', text: line1 },
          { id: 'line2', text: line2 },
        ],
        summary: `${line1}  ${line2}`,
      };
    }
    case 'multimeter': {
      const readouts = reading?.readouts;
      if (!live || readouts === undefined) return blank(['function', 'reading']);
      const mode = control('mode');
      const name = MULTIMETER_FUNCTIONS[String(mode)] ?? String(mode);
      const text = multimeter(mode, readouts);
      return {
        lines: [
          { id: 'function', text: name },
          { id: 'reading', text },
        ],
        summary: `${text}  (${name})`,
      };
    }
    default:
      return null;
  }
}

/** How an option of a `select` control is called in a menu: its own word unless better is known. */
export function optionLabel(
  definition: PartDefinition,
  control: PartControl,
  option: Scalar,
): string {
  if (definition.model.kind === 'instrument') {
    const known =
      definition.model.instrument === 'multimeter' && control.id === 'mode'
        ? MULTIMETER_FUNCTIONS[String(option)]
        : definition.model.instrument === 'signal-generator' && control.id === 'shape'
          ? WAVEFORMS[String(option)]
          : undefined;
    if (known !== undefined) return known;
  }
  return String(option);
}
