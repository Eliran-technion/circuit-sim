export const packageName = '@circuit-sim/mcu';

export { HexError, parseIntelHex, type HexImage } from './intel-hex.ts';
export {
  AVR_CORES,
  describeAvrBoard,
  isAvrCore,
  parsePortPin,
  type AnalogPinSpec,
  type AvrBoardDescriptor,
  type AvrCore,
  type BoardPinSpec,
  type Port,
} from './board.ts';
export { AvrRuntime, MCU_RULES, QUANTUM } from './avr-runtime.ts';
export { describeBoardPins, type BoardPin, type BoardPins } from './board.ts';
export {
  PANEL_MODES,
  PANEL_RULES,
  PanelRuntime,
  type PanelMode,
  type PanelPinReading,
  type PanelSetting,
} from './panel-runtime.ts';
export {
  LOOP_GAP,
  SERIAL_CONTROL,
  SKETCH_FILE,
  describeScriptedBoard,
  sketchModule,
} from './scripted-sketch.ts';
