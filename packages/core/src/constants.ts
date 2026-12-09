/** Boltzmann constant, J/K (exact, SI 2019). */
export const BOLTZMANN = 1.380649e-23;

/** Elementary charge, C (exact, SI 2019). */
export const ELEMENTARY_CHARGE = 1.602176634e-19;

/** Temperature every semiconductor model is evaluated at: 27 °C, the SPICE default. */
export const NOMINAL_TEMPERATURE_K = 300.15;

/** kT/q at the nominal temperature, about 25.865 mV. */
export const THERMAL_VOLTAGE = (BOLTZMANN * NOMINAL_TEMPERATURE_K) / ELEMENTARY_CHARGE;

/** Name of the global reference node. Its voltage is 0 by definition. */
export const GROUND = '0';
