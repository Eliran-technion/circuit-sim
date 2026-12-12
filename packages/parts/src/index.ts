/**
 * @circuit-sim/parts — the part package format.
 *
 * Second layer of the dependency chain (app -> mcu -> parts -> core): may import
 * `@circuit-sim/core` only. Like core, it must run headless in Node and in a Worker.
 */
export const packageName = '@circuit-sim/parts';

export {
  CONTROL_TYPES,
  MODEL_KINDS,
  PART_CATEGORIES,
  PART_SCHEMA_VERSION,
  PIN_GRID_PITCH_MM,
  PIN_TYPES,
  PROPERTY_TYPES,
  SUPPORTED_SCHEMA_VERSIONS,
  type ControlType,
  type ModelKind,
  type PartCategory,
  type PinType,
  type PropertyType,
} from './contract.ts';

export type {
  DamageMode,
  ModelElement,
  ParamValue,
  PartControl,
  PartDefinition,
  PartMeta,
  PartModel,
  PartModel3d,
  PartPin,
  PartProperty,
  PartRule,
  PartVisual,
  PinLimits,
  PinLogic,
  PinOperating,
  RuleEffect,
  RuleMeasure,
  Scalar,
  SelfTest,
  SelfTestExpectation,
  SelfTestPart,
  Solid,
  SolidBinding,
  Vector3,
  VisualBinding,
  VisualDisplay,
} from './types.ts';

export {
  EXPRESSION_FUNCTIONS,
  CompiledExpression,
  ExpressionEvaluationError,
  WindowState,
  compileExpression,
  type Capability,
  type CompileOptions,
  type ExpressionAnalysis,
  type ExpressionScope,
} from './expression/compile.ts';
export {
  ExpressionSyntaxError,
  parseExpression,
  type ExpressionNode,
} from './expression/parser.ts';

export { formatPartError, type PartError } from './validation/errors.ts';
export { SchemaValidator, type JsonSchema } from './validation/json-schema.ts';
export { findJsonSyntaxProblem, type JsonSyntaxProblem } from './validation/json-syntax.ts';
export { stripJsonComments } from './validation/comments.ts';
export {
  parseSelector,
  parseSvg,
  selectElements,
  selectorProblem,
  serializeSvgContent,
  type SvgDocument,
  type SvgElement,
  type SvgResult,
} from './validation/svg.ts';

export {
  loadPart,
  loadPartFromText,
  partSchema,
  unsupportedReason,
  type LoadResult,
  type LoadedDamage,
  type LoadedElement,
  type LoadedPart,
  type ScreenArea,
  type LoadedRule,
  type Measurement,
} from './loader.ts';

export { PartInstance, PartRuntimeError, type PartInstanceOptions } from './model/instance.ts';
export {
  ELEMENT_TYPE_NAMES,
  elementType,
  type ElementType,
  type ParamSpec,
  type ResolvedParams,
} from './model/registry.ts';
export { RuleMonitor } from './rules.ts';
export {
  runSelfTests,
  runSelfTestsAsync,
  type ExpectationResult,
  type SelfTestResult,
} from './selftest.ts';
export {
  COSIM_RULES,
  SCRIPTED_SOLVER_OPTIONS,
  ScriptedRuntime,
  describeScriptedPart,
  type ScriptedDescriptor,
  type ScriptedPinSpec,
  type I2cTarget,
  type SpiTarget,
} from './model/scripted.ts';
export type { BusDirectory, CoSimulation } from './model/cosim.ts';
export { formatQuantity, quantityName } from './format.ts';

export { lockDown, startGuest, type GuestPort } from './sandbox/guest.ts';
export {
  BehaviorSandbox,
  SCRIPT_RULES,
  scriptIssue,
  type CallOutcome,
  type LoadOutcome,
  type SandboxOptions,
  type SandboxWorker,
  type ScriptInit,
} from './sandbox/host.ts';
export {
  SCRIPT_CALLBACKS,
  type GuestToHost,
  type HostToGuest,
  type PinMode,
  type ScriptCallback,
  type ScriptEffect,
  type ScriptSnapshot,
} from './sandbox/protocol.ts';
