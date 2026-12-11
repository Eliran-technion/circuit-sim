/**
 * The pin `type` enum of the part format (docs/SPEC.md, section 8.4). It lives here, at
 * the bottom of the dependency chain, because it is what the generic rule check is
 * driven by; the part format re-exports it. Part of the contract: do not change it
 * without bumping the part schema version.
 */
export const PIN_TYPES = [
  'power_in',
  'power_out',
  'ground',
  'input',
  'output',
  'bidirectional',
  'tri_state',
  'open_drain',
  'open_source',
  'analog_in',
  'analog_out',
  'passive',
  'no_connect',
] as const;

export type PinType = (typeof PIN_TYPES)[number];
