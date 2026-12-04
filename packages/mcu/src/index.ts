/**
 * @circuit-sim/mcu — microcontroller boards.
 *
 * Third layer of the dependency chain (app -> mcu -> parts -> core): may import
 * `@circuit-sim/parts` and `@circuit-sim/core`, never the app.
 *
 * Milestone M9 fills this package with the board adapters (avr8js, later rp2040js),
 * scripted boards and the peripheral-to-pin bridge.
 */
export const packageName = '@circuit-sim/mcu';
