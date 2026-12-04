import type { PartCategory } from '@circuit-sim/parts';

/** Display names for the fixed category enum of the part format (spec section 8.7). */
export const PART_CATEGORY_LABELS: Record<PartCategory, string> = {
  power: 'Power',
  passive: 'Passive',
  semiconductor: 'Semiconductors',
  optoelectronics: 'Optoelectronics',
  'switches-input': 'Switches and input',
  sensors: 'Sensors',
  actuators: 'Actuators',
  displays: 'Displays',
  'ics-logic': 'Logic ICs',
  'ics-analog': 'Analog ICs',
  microcontrollers: 'Microcontrollers',
  modules: 'Modules',
  connectors: 'Connectors',
  instruments: 'Instruments',
  breadboards: 'Breadboards',
};
