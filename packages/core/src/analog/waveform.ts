/**
 * Time functions of independent sources (SPEC 6.2: DC, sine, square, PWL; triangle and
 * duty cycle are here for the signal generator of SPEC 13).
 *
 * Periodic waveforms share one vocabulary: `offset + amplitude * shape(cycle)`, where
 * `cycle` is the position inside the period (0..1) and `phase` shifts it, in radians.
 */
export type Waveform =
  | { readonly type: 'dc'; readonly value: number }
  | {
      readonly type: 'sine';
      readonly offset?: number;
      readonly amplitude: number;
      readonly frequency: number;
      readonly phase?: number;
    }
  | {
      readonly type: 'square';
      readonly offset?: number;
      readonly amplitude: number;
      readonly frequency: number;
      readonly phase?: number;
      /** Fraction of the period spent at `offset + amplitude`. Default 0.5. */
      readonly duty?: number;
    }
  | {
      readonly type: 'triangle';
      readonly offset?: number;
      readonly amplitude: number;
      readonly frequency: number;
      readonly phase?: number;
    }
  | {
      readonly type: 'pwl';
      /** `[time, value]` pairs with strictly increasing times; linear in between. */
      readonly points: readonly (readonly [time: number, value: number])[];
      /** Repeat with a period equal to the last point's time. Default false. */
      readonly repeat?: boolean;
    };

const TWO_PI = 2 * Math.PI;

/**
 * Jumps are evaluated left-continuously: at the exact time of an edge the waveform still
 * has its value from before the edge. The solver lands a step exactly on the edge, so the
 * step ending there integrates the old value and the next (small, damped) step sees the
 * new one. The bias is a billionth of a period.
 */
const EDGE_BIAS = 1e-9;

function fail(label: string, message: string): never {
  throw new RangeError(`${label}: ${message}`);
}

/** Throws a RangeError describing the first thing wrong with the waveform. */
export function validateWaveform(waveform: Waveform, label: string): void {
  switch (waveform.type) {
    case 'dc':
      if (!Number.isFinite(waveform.value)) fail(label, 'the DC value must be finite.');
      return;
    case 'sine':
    case 'square':
    case 'triangle':
      if (!Number.isFinite(waveform.amplitude)) fail(label, 'the amplitude must be finite.');
      if (!Number.isFinite(waveform.offset ?? 0)) fail(label, 'the offset must be finite.');
      if (!Number.isFinite(waveform.phase ?? 0)) fail(label, 'the phase must be finite.');
      if (!(waveform.frequency > 0) || !Number.isFinite(waveform.frequency)) {
        fail(label, 'the frequency must be positive.');
      }
      if (waveform.type === 'square') {
        const duty = waveform.duty ?? 0.5;
        if (!(duty >= 0 && duty <= 1)) fail(label, 'the duty cycle must be between 0 and 1.');
      }
      return;
    case 'pwl': {
      if (waveform.points.length === 0) fail(label, 'a PWL waveform needs at least one point.');
      let previous = -Infinity;
      for (const [time, value] of waveform.points) {
        if (!Number.isFinite(time) || !Number.isFinite(value)) {
          fail(label, 'PWL points must be finite numbers.');
        }
        if (time < 0) fail(label, 'PWL times must not be negative.');
        if (time <= previous) fail(label, 'PWL times must be strictly increasing.');
        previous = time;
      }
      if (waveform.repeat === true && !(previous > 0)) {
        fail(label, 'a repeating PWL waveform must end at a time greater than zero.');
      }
      return;
    }
  }
}

/**
 * Position inside the period, 0 <= cycle < 1, evaluated just before `time` (see EDGE_BIAS).
 * Time zero is the start of the simulation and has no "before", so it is not biased.
 */
function cyclePosition(frequency: number, phase: number | undefined, time: number): number {
  const turns = frequency * time + (phase ?? 0) / TWO_PI - (time > 0 ? EDGE_BIAS : 0);
  return turns - Math.floor(turns);
}

function pwlValue(points: readonly (readonly [number, number])[], time: number): number {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) return 0;
  if (time <= first[0]) return first[1];
  if (time >= last[0]) return last[1];
  // Binary search for the segment containing `time`.
  let low = 0;
  let high = points.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    const point = points[middle];
    if (point !== undefined && point[0] <= time) {
      low = middle;
    } else {
      high = middle;
    }
  }
  const a = points[low];
  const b = points[high];
  if (a === undefined || b === undefined) return last[1];
  return a[1] + ((b[1] - a[1]) * (time - a[0])) / (b[0] - a[0]);
}

export function waveformValue(waveform: Waveform, time: number): number {
  switch (waveform.type) {
    case 'dc':
      return waveform.value;
    case 'sine': {
      const angle = TWO_PI * waveform.frequency * time + (waveform.phase ?? 0);
      return (waveform.offset ?? 0) + waveform.amplitude * Math.sin(angle);
    }
    case 'square': {
      const cycle = cyclePosition(waveform.frequency, waveform.phase, time);
      const high = cycle < (waveform.duty ?? 0.5);
      return (waveform.offset ?? 0) + (high ? waveform.amplitude : -waveform.amplitude);
    }
    case 'triangle': {
      const cycle = cyclePosition(waveform.frequency, waveform.phase, time);
      const shape = cycle < 0.25 ? 4 * cycle : cycle < 0.75 ? 2 - 4 * cycle : 4 * cycle - 4;
      return (waveform.offset ?? 0) + waveform.amplitude * shape;
    }
    case 'pwl': {
      const last = waveform.points[waveform.points.length - 1];
      if (waveform.repeat === true && last !== undefined) {
        const period = last[0];
        const turns = time / period - (time > 0 ? EDGE_BIAS : 0);
        return pwlValue(waveform.points, (turns - Math.floor(turns)) * period);
      }
      return pwlValue(waveform.points, time);
    }
  }
}

function nextPeriodicBreakpoint(
  frequency: number,
  phase: number | undefined,
  fractions: readonly number[],
  time: number,
): number {
  const phaseTurns = (phase ?? 0) / TWO_PI;
  const base = Math.floor(frequency * time + phaseTurns);
  const minimumGap = EDGE_BIAS / frequency;
  let best = Infinity;
  for (let k = base; k <= base + 1; k++) {
    for (const fraction of fractions) {
      const candidate = (k + fraction - phaseTurns) / frequency;
      if (candidate > time + minimumGap && candidate < best) best = candidate;
    }
  }
  return best;
}

/** The first time strictly after `time` at which the waveform jumps or changes slope. */
export function nextWaveformBreakpoint(waveform: Waveform, time: number): number {
  // A flat line has no corners, whatever shape it is a flat version of.
  if ('amplitude' in waveform && waveform.amplitude === 0) return Infinity;
  switch (waveform.type) {
    case 'dc':
    case 'sine':
      return Infinity;
    case 'square': {
      const duty = waveform.duty ?? 0.5;
      if (duty <= 0 || duty >= 1) return Infinity;
      return nextPeriodicBreakpoint(waveform.frequency, waveform.phase, [0, duty], time);
    }
    case 'triangle':
      return nextPeriodicBreakpoint(waveform.frequency, waveform.phase, [0.25, 0.75], time);
    case 'pwl': {
      const last = waveform.points[waveform.points.length - 1];
      if (last === undefined) return Infinity;
      const period = last[0];
      const repeating = waveform.repeat === true;
      const cycleStart = repeating ? Math.floor(time / period) * period : 0;
      const minimumGap = repeating ? period * EDGE_BIAS : 0;
      for (let cycle = 0; cycle <= (repeating ? 1 : 0); cycle++) {
        for (const [pointTime] of waveform.points) {
          const candidate = cycleStart + cycle * period + pointTime;
          if (candidate > time + minimumGap) return candidate;
        }
      }
      return Infinity;
    }
  }
}

/** The largest step that still traces the waveform's shape, or Infinity. */
export function waveformMaxStep(waveform: Waveform): number {
  // Forty points per period keep a sine recognisable in a circuit with no dynamics of
  // its own. Square, triangle and PWL are exact between their breakpoints.
  return waveform.type === 'sine' && waveform.amplitude !== 0
    ? 1 / (40 * waveform.frequency)
    : Infinity;
}
