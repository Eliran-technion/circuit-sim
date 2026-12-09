import { describe, expect, it } from 'vitest';
import {
  nextWaveformBreakpoint,
  validateWaveform,
  waveformMaxStep,
  waveformValue,
  type Waveform,
} from './waveform.ts';

describe('waveformValue', () => {
  it('dc is constant', () => {
    const dc: Waveform = { type: 'dc', value: 3.3 };
    expect(waveformValue(dc, 0)).toBe(3.3);
    expect(waveformValue(dc, 123.4)).toBe(3.3);
  });

  it('sine: offset + amplitude * sin(2 pi f t + phase)', () => {
    const sine: Waveform = { type: 'sine', offset: 1, amplitude: 2, frequency: 50 };
    expect(waveformValue(sine, 0)).toBeCloseTo(1, 12);
    expect(waveformValue(sine, 0.005)).toBeCloseTo(3, 12);
    expect(waveformValue(sine, 0.015)).toBeCloseTo(-1, 12);

    const cosine: Waveform = { type: 'sine', amplitude: 1, frequency: 50, phase: Math.PI / 2 };
    expect(waveformValue(cosine, 0)).toBeCloseTo(1, 12);
  });

  it('square: high for the duty fraction of each period, then low', () => {
    const pwm: Waveform = {
      type: 'square',
      offset: 2.5,
      amplitude: 2.5,
      frequency: 1000,
      duty: 0.25,
    };
    expect(waveformValue(pwm, 0)).toBe(5);
    expect(waveformValue(pwm, 0.0001)).toBe(5);
    expect(waveformValue(pwm, 0.0003)).toBe(0);
    expect(waveformValue(pwm, 0.0009)).toBe(0);
    expect(waveformValue(pwm, 0.0011)).toBe(5);
  });

  it('square: defaults to a 50 % duty cycle around zero', () => {
    const square: Waveform = { type: 'square', amplitude: 1, frequency: 10 };
    expect(waveformValue(square, 0.01)).toBe(1);
    expect(waveformValue(square, 0.06)).toBe(-1);
  });

  it('square: still has the old value exactly on an edge (left-continuous)', () => {
    const square: Waveform = { type: 'square', offset: 2.5, amplitude: 2.5, frequency: 1000 };
    const fallingEdge = nextWaveformBreakpoint(square, 0);
    const risingEdge = nextWaveformBreakpoint(square, fallingEdge);

    expect(fallingEdge).toBeCloseTo(0.0005, 15);
    expect(waveformValue(square, fallingEdge)).toBe(5);
    expect(waveformValue(square, fallingEdge + 1e-6)).toBe(0);
    expect(risingEdge).toBeCloseTo(0.001, 15);
    expect(waveformValue(square, risingEdge)).toBe(0);
    expect(waveformValue(square, risingEdge + 1e-6)).toBe(5);
  });

  it('triangle: starts at the offset, peaks at a quarter period', () => {
    const triangle: Waveform = { type: 'triangle', offset: 1, amplitude: 2, frequency: 100 };
    expect(waveformValue(triangle, 0)).toBeCloseTo(1, 9);
    expect(waveformValue(triangle, 0.0025)).toBeCloseTo(3, 6);
    expect(waveformValue(triangle, 0.005)).toBeCloseTo(1, 6);
    expect(waveformValue(triangle, 0.0075)).toBeCloseTo(-1, 6);
    expect(waveformValue(triangle, 0.00125)).toBeCloseTo(2, 6);
  });

  it('pwl: interpolates between points and holds the ends', () => {
    const ramp: Waveform = {
      type: 'pwl',
      points: [
        [0.001, 0],
        [0.002, 10],
        [0.004, 4],
      ],
    };
    expect(waveformValue(ramp, 0)).toBe(0);
    expect(waveformValue(ramp, 0.0015)).toBeCloseTo(5, 12);
    expect(waveformValue(ramp, 0.002)).toBe(10);
    expect(waveformValue(ramp, 0.003)).toBeCloseTo(7, 12);
    expect(waveformValue(ramp, 1)).toBe(4);
  });

  it('pwl: repeats with the period of its last point', () => {
    const sawtooth: Waveform = {
      type: 'pwl',
      points: [
        [0, 0],
        [0.001, 1],
      ],
      repeat: true,
    };
    expect(waveformValue(sawtooth, 0)).toBe(0);
    expect(waveformValue(sawtooth, 0.0005)).toBeCloseTo(0.5, 6);
    expect(waveformValue(sawtooth, 0.0025)).toBeCloseTo(0.5, 6);
    // Left-continuous at the wrap: still at the top exactly on the period boundary.
    expect(waveformValue(sawtooth, 0.001)).toBeCloseTo(1, 6);
  });
});

describe('nextWaveformBreakpoint', () => {
  it('dc and sine have none', () => {
    expect(nextWaveformBreakpoint({ type: 'dc', value: 1 }, 0)).toBe(Infinity);
    expect(nextWaveformBreakpoint({ type: 'sine', amplitude: 1, frequency: 50 }, 0)).toBe(Infinity);
  });

  it('square: every edge, in order, without repeating one', () => {
    const pwm: Waveform = { type: 'square', amplitude: 1, frequency: 1000, duty: 0.2 };
    const edges: number[] = [];
    let time = 0;
    for (let i = 0; i < 5; i++) {
      time = nextWaveformBreakpoint(pwm, time);
      edges.push(time);
    }

    [0.0002, 0.001, 0.0012, 0.002, 0.0022].forEach((expected, i) => {
      expect(edges[i]).toBeCloseTo(expected, 12);
    });
  });

  it('square: no edges when the duty cycle is 0 or 1', () => {
    expect(nextWaveformBreakpoint({ type: 'square', amplitude: 1, frequency: 1, duty: 0 }, 0)).toBe(
      Infinity,
    );
    expect(nextWaveformBreakpoint({ type: 'square', amplitude: 1, frequency: 1, duty: 1 }, 0)).toBe(
      Infinity,
    );
  });

  it('square: respects the phase', () => {
    // A phase of pi puts the waveform half a period ahead: it starts in its low half.
    const shifted: Waveform = { type: 'square', amplitude: 1, frequency: 1000, phase: Math.PI };
    expect(waveformValue(shifted, 0.0001)).toBe(-1);
    expect(nextWaveformBreakpoint(shifted, 0)).toBeCloseTo(0.0005, 12);
    expect(waveformValue(shifted, 0.0006)).toBe(1);
  });

  it('triangle: the two corners of each period', () => {
    const triangle: Waveform = { type: 'triangle', amplitude: 1, frequency: 100 };
    expect(nextWaveformBreakpoint(triangle, 0)).toBeCloseTo(0.0025, 12);
    expect(nextWaveformBreakpoint(triangle, 0.0025)).toBeCloseTo(0.0075, 12);
    expect(nextWaveformBreakpoint(triangle, 0.0075)).toBeCloseTo(0.0125, 12);
  });

  it('pwl: each corner once, then none', () => {
    const ramp: Waveform = {
      type: 'pwl',
      points: [
        [0, 0],
        [0.001, 1],
        [0.003, 0],
      ],
    };
    expect(nextWaveformBreakpoint(ramp, 0)).toBe(0.001);
    expect(nextWaveformBreakpoint(ramp, 0.001)).toBe(0.003);
    expect(nextWaveformBreakpoint(ramp, 0.003)).toBe(Infinity);
  });

  it('pwl: keeps producing corners when repeating', () => {
    const sawtooth: Waveform = {
      type: 'pwl',
      points: [
        [0, 0],
        [0.001, 1],
      ],
      repeat: true,
    };
    expect(nextWaveformBreakpoint(sawtooth, 0)).toBeCloseTo(0.001, 12);
    expect(nextWaveformBreakpoint(sawtooth, 0.001)).toBeCloseTo(0.002, 12);
    expect(nextWaveformBreakpoint(sawtooth, 0.0055)).toBeCloseTo(0.006, 12);
  });
});

describe('waveformMaxStep', () => {
  it('resolves a sine with forty points per period', () => {
    expect(waveformMaxStep({ type: 'sine', amplitude: 1, frequency: 1000 })).toBeCloseTo(25e-6, 12);
  });

  it('leaves piecewise-linear shapes to their breakpoints', () => {
    expect(waveformMaxStep({ type: 'dc', value: 1 })).toBe(Infinity);
    expect(waveformMaxStep({ type: 'square', amplitude: 1, frequency: 1000 })).toBe(Infinity);
    expect(waveformMaxStep({ type: 'triangle', amplitude: 1, frequency: 1000 })).toBe(Infinity);
  });
});

describe('validateWaveform', () => {
  const invalid: [string, Waveform][] = [
    ['a non-finite DC value', { type: 'dc', value: Number.NaN }],
    ['a zero frequency', { type: 'sine', amplitude: 1, frequency: 0 }],
    ['a negative frequency', { type: 'square', amplitude: 1, frequency: -5 }],
    ['an infinite amplitude', { type: 'triangle', amplitude: Infinity, frequency: 1 }],
    ['a duty cycle above 1', { type: 'square', amplitude: 1, frequency: 1, duty: 1.5 }],
    ['no PWL points', { type: 'pwl', points: [] }],
    [
      'PWL times that go backwards',
      {
        type: 'pwl',
        points: [
          [1, 0],
          [0.5, 1],
        ],
      },
    ],
    [
      'a repeated PWL time',
      {
        type: 'pwl',
        points: [
          [1, 0],
          [1, 1],
        ],
      },
    ],
    ['a negative PWL time', { type: 'pwl', points: [[-1, 0]] }],
    ['a repeating PWL with zero length', { type: 'pwl', points: [[0, 1]], repeat: true }],
  ];

  it.each(invalid)('rejects %s, naming the source', (_, waveform) => {
    expect(() => {
      validateWaveform(waveform, 'V1');
    }).toThrow(/^V1: /);
  });

  it('accepts every well-formed shape', () => {
    const valid: Waveform[] = [
      { type: 'dc', value: -5 },
      { type: 'sine', amplitude: 0, frequency: 1e6, phase: 3 },
      { type: 'square', amplitude: 1, frequency: 1, duty: 0 },
      { type: 'triangle', offset: -1, amplitude: 1, frequency: 0.1 },
      { type: 'pwl', points: [[0, 1]] },
    ];
    for (const waveform of valid) {
      expect(() => {
        validateWaveform(waveform, 'V1');
      }).not.toThrow();
    }
  });
});
