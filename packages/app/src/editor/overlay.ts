/**
 * How readings become colour and motion on the wires (SPEC 12: "Voltage (wire colour
 * scale), Current (animated flow, speed proportional to current)"). Nothing here
 * measures anything: the numbers come from the simulation's snapshot.
 */

const NEGATIVE = [0x15, 0x65, 0xc0] as const;
const ZERO = [0x7d, 0x87, 0x90] as const;
const POSITIVE = [0xd3, 0x2f, 0x2f] as const;

/** Top of the voltage scale: the next of 1, 2, 5, 10, 20, 50... at or above the largest voltage. */
export function voltageRange(voltages: Readonly<Record<string, number>>): number {
  let largest = 0;
  for (const value of Object.values(voltages)) largest = Math.max(largest, Math.abs(value));
  if (largest <= 1) return 1;
  const decade = 10 ** Math.floor(Math.log10(largest));
  for (const step of [1, 2, 5, 10]) {
    if (largest <= step * decade * (1 + 1e-9)) return step * decade;
  }
  return 10 * decade;
}

/** Colour of a voltage on a scale from -range (blue) through 0 (grey) to +range (red). */
export function voltageColor(voltage: number, range: number): string {
  const t = Math.max(-1, Math.min(1, voltage / range));
  const end = t < 0 ? NEGATIVE : POSITIVE;
  const mix = Math.abs(t);
  return `#${ZERO.map((zero, channel) =>
    Math.round(zero + ((end[channel] ?? zero) - zero) * mix)
      .toString(16)
      .padStart(2, '0'),
  ).join('')}`;
}

/** Speed of the flow marks for one ampere, mm of wire per second. */
export const FLOW_MM_PER_S_PER_A = 1000;
/** The marks never move faster than this, or they would be a blur, mm/s. */
export const FLOW_MAX_MM_PER_S = 120;
/** Below this the wire is shown as carrying nothing, A. */
export const FLOW_MIN_A = 1e-6;

/**
 * How fast, and which way, the flow marks of a wire move: proportional to its current,
 * positive from the wire's first end to its second.
 */
export function flowSpeed(current: number): number {
  if (Math.abs(current) < FLOW_MIN_A) return 0;
  return Math.sign(current) * Math.min(FLOW_MAX_MM_PER_S, Math.abs(current) * FLOW_MM_PER_S_PER_A);
}
