import type { TraceChunk } from './simulation.ts';

/**
 * What an oscilloscope does with the samples the simulation recorded (SPEC 13): keeps
 * the recent ones, finds where a sweep begins, and measures what a sweep shows. Nothing
 * here invents a value: every number is read from, or computed over, samples that the
 * solver produced.
 */

/** Most samples a memory keeps. Older ones make room for newer ones. */
const MAX_SAMPLES = 400_000;

/** The first index whose time is at or after `time`; `times.length` when there is none. */
function indexAtOrAfter(times: readonly number[], time: number): number {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((times[middle] ?? Infinity) < time) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/** The recent past of an instrument's traces. */
export class TraceMemory {
  readonly names: readonly string[];
  private stamps: number[] = [];
  private series: number[][];

  constructor(names: readonly string[]) {
    this.names = [...names];
    this.series = this.names.map(() => []);
  }

  /** Simulation time of each sample, s, increasing. */
  get times(): readonly number[] {
    return this.stamps;
  }

  /** The samples of one trace, or nothing for a name the instrument does not have. */
  values(name: string): readonly number[] {
    return this.series[this.names.indexOf(name)] ?? [];
  }

  /** Time of the oldest sample still kept, s. */
  get start(): number | undefined {
    return this.stamps[0];
  }

  /** Time of the newest sample, s. */
  get end(): number | undefined {
    return this.stamps[this.stamps.length - 1];
  }

  clear(): void {
    this.stamps = [];
    this.series = this.names.map(() => []);
  }

  /**
   * A memory of its own holding the samples between two moments, with one more on each
   * side so that the traces can be drawn to the edges: what a screen keeps when it is
   * held still while the recording goes on.
   */
  slice(from: number, to: number): TraceMemory {
    const first = Math.max(0, indexAtOrAfter(this.stamps, from) - 1);
    const last = Math.min(this.stamps.length, indexAtOrAfter(this.stamps, to) + 1);
    const copy = new TraceMemory(this.names);
    copy.stamps = this.stamps.slice(first, last);
    copy.series = this.series.map((values) => values.slice(first, last));
    return copy;
  }

  /** Adds what the simulation recorded since the last time. */
  append(chunk: TraceChunk): void {
    const [first] = chunk.times;
    if (first === undefined) return;
    // Time went back: the circuit was reset or rebuilt, and the old samples are of another run.
    if (first <= (this.end ?? -Infinity)) this.clear();
    for (const time of chunk.times) this.stamps.push(time);
    this.names.forEach((name, index) => {
      const incoming = chunk.values[chunk.names.indexOf(name)];
      const target = this.series[index];
      if (target === undefined) return;
      for (let k = 0; k < chunk.times.length; k++) target.push(incoming?.[k] ?? 0);
    });
    if (this.stamps.length > MAX_SAMPLES * 1.25) {
      this.stamps = this.stamps.slice(-MAX_SAMPLES);
      this.series = this.series.map((values) => values.slice(-MAX_SAMPLES));
    }
  }
}

/** The value of a trace at a moment, read off the straight line between its two neighbours. */
export function valueAt(times: readonly number[], values: readonly number[], time: number): number {
  const after = indexAtOrAfter(times, time);
  if (after <= 0) return values[0] ?? 0;
  if (after >= times.length) return values[values.length - 1] ?? 0;
  const t0 = times[after - 1] ?? 0;
  const t1 = times[after] ?? 0;
  const v0 = values[after - 1] ?? 0;
  const v1 = values[after] ?? 0;
  return t1 === t0 ? v1 : v0 + ((v1 - v0) * (time - t0)) / (t1 - t0);
}

export type TriggerEdge = 'rising' | 'falling';

/**
 * The last moment in `[after, before]` at which a trace passes `level` in the direction
 * of `edge`, or undefined when it does not.
 */
export function lastCrossing(
  times: readonly number[],
  values: readonly number[],
  level: number,
  edge: TriggerEdge,
  after: number,
  before: number,
): number | undefined {
  const last = Math.min(times.length - 1, indexAtOrAfter(times, before));
  for (let k = last; k >= 1; k--) {
    const t1 = times[k] ?? 0;
    const t0 = times[k - 1] ?? 0;
    if (t1 < after) return undefined;
    const v0 = values[k - 1] ?? 0;
    const v1 = values[k] ?? 0;
    const crossed = edge === 'rising' ? v0 < level && v1 >= level : v0 > level && v1 <= level;
    if (!crossed) continue;
    const at = t0 + ((level - v0) / (v1 - v0)) * (t1 - t0);
    if (at >= after && at <= before) return at;
  }
  return undefined;
}

/** Horizontal divisions of the screen. */
export const SCOPE_DIVISIONS = 10;
/** Vertical divisions of the screen. */
export const SCOPE_ROWS = 8;
/** Where on the screen the trigger moment sits, as a fraction of its width. */
export const TRIGGER_POSITION = 0.2;
/** From this much time across the screen on, the trace rolls instead of waiting for a trigger, s. */
export const ROLL_SPAN_SECONDS = 2;

export interface SweepSettings {
  readonly secondsPerDivision: number;
  /** Name of the trace the trigger watches. */
  readonly source: string;
  readonly level: number;
  readonly edge: TriggerEdge;
  /** `auto` draws something even without a trigger; `normal` waits for one. */
  readonly mode: 'auto' | 'normal';
}

/** The stretch of time a screen shows. */
export interface Sweep {
  readonly from: number;
  readonly to: number;
  /** The trigger moment, when the sweep was started by one. */
  readonly triggeredAt?: number;
}

/**
 * The newest sweep the memory holds in full: one that starts at a trigger if there is a
 * recent one, the latest stretch of time otherwise (in `auto` mode, and always when the
 * time base is slow enough for the trace to roll).
 */
export function findSweep(memory: TraceMemory, settings: SweepSettings): Sweep | undefined {
  const { start, end } = memory;
  if (start === undefined || end === undefined) return undefined;
  const span = SCOPE_DIVISIONS * settings.secondsPerDivision;
  const free: Sweep = { from: end - span, to: end };
  if (span >= ROLL_SPAN_SECONDS) return free;

  const before = span * TRIGGER_POSITION;
  const after = span - before;
  // A trigger counts if everything that follows it on the screen has been recorded...
  const latest = end - after;
  // ...and it is recent: a real oscilloscope in auto mode gives up waiting after a while.
  const earliest = Math.max(start, latest - Math.max(2 * span, 0.25));
  const at = lastCrossing(
    memory.times,
    memory.values(settings.source),
    settings.level,
    settings.edge,
    earliest,
    latest,
  );
  if (at !== undefined) return { from: at - before, to: at + after, triggeredAt: at };
  return settings.mode === 'auto' ? free : undefined;
}

/** What a stretch of a trace measures (SPEC 13: "freq, Vpp, Vrms, duty"). */
export interface TraceMeasurements {
  readonly min: number;
  readonly max: number;
  readonly peakToPeak: number;
  /** Over whole periods when the trace repeats, over the whole stretch otherwise. */
  readonly mean: number;
  /** Root mean square, over the same time as `mean`. */
  readonly rms: number;
  /** Whole periods found in the stretch. */
  readonly cycles: number;
  /** Present when at least one whole period was found. */
  readonly period?: number;
  readonly frequency?: number;
  /** Fraction of a period spent above the middle level. */
  readonly duty?: number;
}

/**
 * The extreme of the parabola through three samples, when the middle one is the
 * largest (or smallest) of them: nearer the true peak of a rounded crest than the
 * sample itself. At a corner (the edge of a square wave, the tip of a triangle) a
 * parabola would overshoot, and the simulation puts a sample on the corner anyway: there
 * the sample stands. `span` is the trace's whole excursion, to tell the two apart.
 */
function refinedPeak(
  times: readonly number[],
  values: readonly number[],
  index: number,
  fallback: number,
  span: number,
): number {
  const t0 = times[index - 1];
  const t1 = times[index];
  const t2 = times[index + 1];
  const v0 = values[index - 1];
  const v1 = values[index];
  const v2 = values[index + 1];
  if (
    t0 === undefined ||
    t1 === undefined ||
    t2 === undefined ||
    v0 === undefined ||
    v1 === undefined ||
    v2 === undefined
  ) {
    return fallback;
  }
  // Newton's divided differences of the three points.
  const first = (v1 - v0) / (t1 - t0);
  const second = ((v2 - v1) / (t2 - t1) - first) / (t2 - t0);
  if (second === 0 || !Number.isFinite(second)) return fallback;
  const at = (t0 + t1) / 2 - first / (2 * second);
  if (at <= t0 || at >= t2) return fallback;
  // A rounded crest: the neighbours lie only a little below the highest sample, and
  // about as far from it in time on either side. Just before an edge the simulation
  // takes a very short step, and a parabola through such a lopsided triple shoots far
  // above anything the trace does.
  const reach = Math.max(Math.abs(v1 - v0), Math.abs(v1 - v2));
  const lopsided = Math.max(t1 - t0, t2 - t1) > 4 * Math.min(t1 - t0, t2 - t1);
  if (reach > 0.05 * span || lopsided) return fallback;
  const peak = v0 + first * (at - t0) + second * (at - t0) * (at - t1);
  // The crest of a smooth curve is never further above its highest sample than this.
  return Math.abs(peak - v1) <= reach / 2 ? peak : fallback;
}

/** Measures a trace between two moments. Undefined when fewer than two samples lie there. */
export function measureTrace(
  times: readonly number[],
  values: readonly number[],
  from: number,
  to: number,
): TraceMeasurements | undefined {
  const first = indexAtOrAfter(times, from);
  const end = indexAtOrAfter(times, to);
  const last = end < times.length && times[end] === to ? end : end - 1;
  if (last - first < 1) return undefined;

  let minIndex = first;
  let maxIndex = first;
  for (let k = first; k <= last; k++) {
    if ((values[k] ?? 0) < (values[minIndex] ?? 0)) minIndex = k;
    if ((values[k] ?? 0) > (values[maxIndex] ?? 0)) maxIndex = k;
  }
  const inside = (index: number): boolean => index > first && index < last;
  const sampleMin = values[minIndex] ?? 0;
  const sampleMax = values[maxIndex] ?? 0;
  const span = sampleMax - sampleMin;
  const min = inside(minIndex) ? refinedPeak(times, values, minIndex, sampleMin, span) : sampleMin;
  const max = inside(maxIndex) ? refinedPeak(times, values, maxIndex, sampleMax, span) : sampleMax;
  const peakToPeak = max - min;

  // Periods are counted between upward passes of the middle level, with enough
  // hysteresis that a ripple on a flat top is not taken for a period.
  const middle = (max + min) / 2;
  const band = 0.1 * peakToPeak;
  const rises: number[] = [];
  const falls: number[] = [];
  if (peakToPeak > 1e-9 + 1e-6 * Math.abs(middle)) {
    let state: 'low' | 'high' | 'unknown' = 'unknown';
    let passedAt: number | undefined;
    for (let k = first + 1; k <= last; k++) {
      const v0 = values[k - 1] ?? 0;
      const v1 = values[k] ?? 0;
      const t0 = times[k - 1] ?? 0;
      const t1 = times[k] ?? 0;
      if ((v0 < middle && v1 >= middle) || (v0 > middle && v1 <= middle)) {
        passedAt = t0 + ((middle - v0) / (v1 - v0)) * (t1 - t0);
      }
      if (v1 > middle + band && state !== 'high') {
        if (state === 'low' && passedAt !== undefined) rises.push(passedAt);
        state = 'high';
      } else if (v1 < middle - band && state !== 'low') {
        if (state === 'high' && passedAt !== undefined) falls.push(passedAt);
        state = 'low';
      }
    }
  }

  const firstRise = rises[0];
  const lastRise = rises[rises.length - 1];
  const periodic = firstRise !== undefined && lastRise !== undefined && rises.length >= 2;
  const a = periodic ? firstRise : (times[first] ?? from);
  const b = periodic ? lastRise : (times[last] ?? to);

  // Mean and mean square over [a, b]: exact for the straight lines between samples.
  let sum = 0;
  let squares = 0;
  for (let k = first + 1; k <= last; k++) {
    const t0 = Math.max(times[k - 1] ?? 0, a);
    const t1 = Math.min(times[k] ?? 0, b);
    if (t1 <= t0) continue;
    const v0 = valueAt(times, values, t0);
    const v1 = valueAt(times, values, t1);
    sum += ((v0 + v1) / 2) * (t1 - t0);
    squares += ((v0 * v0 + v0 * v1 + v1 * v1) / 3) * (t1 - t0);
  }
  const length = b - a;
  const mean = length > 0 ? sum / length : (values[first] ?? 0);
  const rms = length > 0 ? Math.sqrt(squares / length) : Math.abs(values[first] ?? 0);

  if (!periodic) return { min, max, peakToPeak, mean, rms, cycles: 0 };
  const cycles = rises.length - 1;
  const period = (lastRise - firstRise) / cycles;
  // Time above the middle level: from each rise to the fall that follows it.
  let high = 0;
  for (let k = 0; k < cycles; k++) {
    const rise = rises[k] ?? 0;
    const next = rises[k + 1] ?? 0;
    const fall = falls.find((time) => time > rise && time < next);
    if (fall !== undefined) high += fall - rise;
  }
  return {
    min,
    max,
    peakToPeak,
    mean,
    rms,
    cycles,
    period,
    frequency: 1 / period,
    duty: high / (lastRise - firstRise),
  };
}

/**
 * A sweep as a table: one line per sample, the time in seconds from the start of the
 * sweep and then each trace (SPEC 13, CSV export).
 */
export function sweepCsv(memory: TraceMemory, names: readonly string[], sweep: Sweep): string {
  const { times } = memory;
  const first = indexAtOrAfter(times, sweep.from);
  const lines = [['time_s', ...names].join(',')];
  for (let k = first; k < times.length && (times[k] ?? Infinity) <= sweep.to; k++) {
    const time = (times[k] ?? 0) - sweep.from;
    lines.push(
      [time.toPrecision(9), ...names.map((name) => String(memory.values(name)[k] ?? 0))]
        .map((cell) => String(Number(cell)))
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The steps of a scale knob: 1, 2, 5, 10, 20, 50, ... between two ends. */
export function scaleSteps(from: number, to: number): number[] {
  const steps: number[] = [];
  for (let decade = Math.floor(Math.log10(from)); decade <= Math.ceil(Math.log10(to)); decade++) {
    for (const mantissa of [1, 2, 5]) {
      const value = Number((mantissa * 10 ** decade).toPrecision(1));
      if (value >= from * 0.999 && value <= to * 1.001) steps.push(value);
    }
  }
  return steps;
}
