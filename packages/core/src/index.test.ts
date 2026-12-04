import { describe, expect, it } from 'vitest';
import { packageName } from './index.ts';

describe('@circuit-sim/core', () => {
  it('is importable from the test harness', () => {
    expect(packageName).toBe('@circuit-sim/core');
  });

  it('is tested headless, without a DOM', () => {
    expect('document' in globalThis).toBe(false);
    expect('window' in globalThis).toBe(false);
  });
});
