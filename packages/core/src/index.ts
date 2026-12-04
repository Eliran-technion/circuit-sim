/**
 * @circuit-sim/core — the simulation core.
 *
 * Bottom layer of the dependency chain (app -> mcu -> parts -> core). Everything
 * here is pure TypeScript that must run unchanged in Node (tests, CLI) and in a
 * Web Worker: no DOM, no Node APIs, no imports from other workspace packages.
 * The package's tsconfig enforces this by compiling with the ES library only.
 *
 * Milestone M1 fills this package with the netlist, the MNA solver and the
 * primitive elements.
 */
export const packageName = '@circuit-sim/core';
