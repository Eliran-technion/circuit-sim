/**
 * @circuit-sim/core — the simulation core.
 *
 * Bottom layer of the dependency chain (app -> mcu -> parts -> core). Everything
 * here is pure TypeScript that must run unchanged in Node (tests, CLI) and in a
 * Web Worker: no DOM, no Node APIs, no imports from other workspace packages.
 * The package's tsconfig enforces this by compiling with the ES library only.
 */
export const packageName = '@circuit-sim/core';

export {
  BOLTZMANN,
  ELEMENTARY_CHARGE,
  GROUND,
  NOMINAL_TEMPERATURE_K,
  THERMAL_VOLTAGE,
} from './constants.ts';

export {
  SOLVER_RULES,
  createIssue,
  type Issue,
  type IssueMeasurement,
  type IssuePhase,
  type IssueSeverity,
  type IssueTargets,
  type PinRef,
  type SolverRuleId,
} from './issues.ts';

export { DisjointSet } from './netlist/disjoint-set.ts';
export { Netlist, parsePinKey, pinKey, type Net } from './netlist/netlist.ts';

export { DenseLu, type LinearSolver } from './linalg/dense-lu.ts';

export { Circuit } from './analog/circuit.ts';
export { CircuitElement, type ElementShape } from './analog/element.ts';
export { MnaSolver } from './analog/mna-solver.ts';
export type { Solver, SolverOptions, SolverStats } from './analog/solver.ts';
export { diagnoseTopology, type AnalysisMode } from './analog/topology.ts';
export type {
  EdgeKind,
  ElementHost,
  ElementLayout,
  EventElement,
  IntegrationMethod,
  IterationStamper,
  MatrixStamper,
  NodeName,
  ReactiveElement,
  RhsStamper,
  StampContext,
  TimedElement,
  TopologyEdge,
} from './analog/types.ts';
export {
  nextWaveformBreakpoint,
  validateWaveform,
  waveformMaxStep,
  waveformValue,
  type Waveform,
} from './analog/waveform.ts';

export {
  BehavioralSource,
  ThresholdSensor,
  type BehavioralFunction,
  type BehavioralSourceParams,
  type ThresholdSensorParams,
} from './analog/elements/behavioral.ts';
export {
  Cccs,
  Ccvs,
  Vccs,
  Vcvs,
  type GainParams,
  type TransconductanceParams,
  type TransresistanceParams,
} from './analog/elements/controlled.ts';
export { OpAmp, type OpAmpParams } from './analog/elements/opamp.ts';
export {
  Capacitor,
  DigitalDriver,
  Inductor,
  Resistor,
  Switch,
  type CapacitorParams,
  type DigitalDriverParams,
  type DriverLevel,
  type InductorParams,
  type ResistorParams,
  type SwitchParams,
} from './analog/elements/passive.ts';
export {
  Bjt,
  Diode,
  Mosfet,
  type BjtParams,
  type DiodeParams,
  type MosfetParams,
} from './analog/elements/semiconductors.ts';
export {
  LogicPin,
  type LogicLevel,
  type LogicMode,
  type LogicPinParams,
  type LogicPull,
} from './analog/elements/logic.ts';
export {
  CurrentSource,
  RegulatedSource,
  VoltageSource,
  type CurrentSourceParams,
  type RegulatedSourceParams,
  type RegulationMode,
  type VoltageSourceParams,
} from './analog/elements/sources.ts';

export { formatQuantity, quantityName } from './format.ts';

export { PIN_TYPES, type PinType } from './erc/pin-types.ts';
export { pinPairVerdict, pinTypeName, type PinPairVerdict } from './erc/pin-matrix.ts';
export type {
  ErcCircuit,
  ErcElement,
  ErcElementRole,
  ErcPart,
  ErcPin,
  ErcPinLimits,
  ErcPinLogic,
  ErcWire,
  ErcWireEnd,
} from './erc/types.ts';
export { describeElement } from './erc/describe.ts';
export { STATIC_RULE_IDS, checkWiring, type StaticRuleId } from './erc/static.ts';
export {
  RUNTIME_RULE_IDS,
  RuntimeRules,
  SUSTAIN_SECONDS,
  UNDEFINED_LEVEL_SECONDS,
  type RuntimeReadings,
  type RuntimeRuleId,
} from './erc/runtime.ts';
