import { packageName as corePackageName } from '@circuit-sim/core';
import { packageName as partsPackageName } from '@circuit-sim/parts';
import { describe, expect, it } from 'vitest';
import { packageName } from './index.ts';

describe('@circuit-sim/mcu', () => {
  it('is importable from the test harness', () => {
    expect(packageName).toBe('@circuit-sim/mcu');
  });

  it('resolves the workspace packages below it', () => {
    expect(corePackageName).toBe('@circuit-sim/core');
    expect(partsPackageName).toBe('@circuit-sim/parts');
  });
});
