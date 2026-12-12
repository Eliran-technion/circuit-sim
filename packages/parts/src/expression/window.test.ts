import { describe, expect, it } from 'vitest';
import { WindowState } from './compile.ts';

/** The mean over the window summed from scratch, as the definition reads. */
function plainMean(samples: readonly [number, number][], duration: number): number {
  const [time] = samples[samples.length - 1] ?? [0];
  const start = time - duration;
  let area = 0;
  for (let i = 1; i < samples.length; i++) {
    let [t0, v0] = samples[i - 1] ?? [0, 0];
    const [t1, v1] = samples[i] ?? [0, 0];
    if (t1 <= start) continue;
    if (t0 < start) {
      v0 += ((v1 - v0) * (start - t0)) / (t1 - t0);
      t0 = start;
    }
    area += ((v0 + v1) / 2) * (t1 - t0);
  }
  return area / duration;
}

/** A small, repeatable random number generator. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('the windowed mean of avg() and rms()', () => {
  it('matches the plain sum over many uneven steps', () => {
    const next = random(7);
    const window = new WindowState(0.05);
    const samples: [number, number][] = [];
    let time = 0;
    for (let k = 0; k < 20_000; k++) {
      // Uneven steps, sometimes a repeat of the same moment.
      if (next() > 0.1) time += next() * 2e-4;
      const value = Math.sin(time * 300) * 5 + next();
      const last = samples[samples.length - 1];
      if (last?.[0] === time) last[1] = value;
      else samples.push([time, value]);
      const mean = window.update(time, value);
      if (k % 997 === 0) expect(mean).toBeCloseTo(plainMean(samples, 0.05), 9);
    }
  });

  it('counts the time before the start as zero', () => {
    const window = new WindowState(1);
    window.update(0, 2);
    expect(window.update(0.5, 2)).toBeCloseTo(1, 12);
  });

  it('starts again when the time goes back', () => {
    const window = new WindowState(1);
    window.update(0, 4);
    window.update(2, 4);
    window.update(0, 1);
    expect(window.update(1, 1)).toBeCloseTo(1, 12);
  });
});
