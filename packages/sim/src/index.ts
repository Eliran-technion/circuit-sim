/**
 * @circuit-sim/sim — the headless simulation session.
 *
 * Sits between the user interface and the engines (app -> sim -> mcu -> parts -> core):
 * the project model and its editing, the netlist of a project, and from milestone M4 the
 * run loop. Like the layers below it, it must run in Node and in a Worker.
 */
export const packageName = '@circuit-sim/sim';

export {
  PANEL_CONTROL,
  PROJECT_FILE_VERSION,
  createProject,
  samePin,
  type DamageState,
  type FirmwareData,
  type FirmwareMode,
  type FirmwareProgram,
  type PanelField,
  type PartInstanceData,
  type PartLookup,
  type Point,
  type Project,
  type ProjectSettings,
  type Rotation,
  type WireData,
} from './project/types.ts';

export {
  HoleIndex,
  INSERTION_TOLERANCE_MM,
  SNAP_RADIUS_MM,
  boundsOverlap,
  buildHoleIndex,
  containsPoint,
  distance,
  findInsertions,
  isBreadboard,
  localToBench,
  nextRotation,
  partBounds,
  pinPosition,
  rotateVector,
  snapPartPosition,
  snapToGrid,
  type Bounds,
  type Hole,
  type Insertion,
} from './project/layout.ts';

export { buildProjectNetlist, type ProjectNetlist } from './project/netlist.ts';

export {
  GROUND_WIRE_COLOR,
  ProjectEditError,
  SUPPLY_WIRE_COLOR,
  WIRE_COLORS,
  addPart,
  addWire,
  defaultWireColor,
  duplicateParts,
  moveParts,
  nextId,
  referencePrefix,
  removeParts,
  removeWires,
  renameProject,
  setRealisticDamage,
  rotateParts,
  partControls,
  setPanelPin,
  setFirmware,
  setPartControl,
  setPartProperty,
  updateWire,
} from './project/edits.ts';

export {
  MCU_NOT_EMULATED,
  MCU_PROGRAM_INVALID,
  PART_MODEL_ERROR,
  Simulation,
  PART_DESTROYED,
  type BoardMode,
  type BoardReading,
  type PartDamage,
  type PartReading,
  type ScreenReading,
  type Snapshot,
  type TraceChunk,
  type UnsupportedPart,
} from './run/simulation.ts';

export { WireCurrents } from './run/wire-currents.ts';
export { checkProject, describeCircuit } from './run/erc-input.ts';
export {
  ROLL_SPAN_SECONDS,
  SCOPE_DIVISIONS,
  SCOPE_ROWS,
  TRIGGER_POSITION,
  TraceMemory,
  findSweep,
  lastCrossing,
  measureTrace,
  scaleSteps,
  sweepCsv,
  valueAt,
  type Sweep,
  type SweepSettings,
  type TraceMeasurements,
  type TriggerEdge,
} from './run/scope.ts';

export {
  FRAME_INTERVAL_MS,
  QUANTUM_S,
  SimulationServer,
  type ClientMessage,
  type Frame,
  type ServerMessage,
  type SimulationHost,
  type SimulationStatus,
} from './run/server.ts';

export {
  embedPartDefinitions,
  parseProject,
  projectFileName,
  serializeProject,
  type ParseProjectResult,
} from './project/file.ts';
