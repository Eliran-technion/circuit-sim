/**
 * The issue object of the electrical rule check (docs/SPEC.md, section 10.1).
 * This shape is part of the contract: the Problems panel, the rule engine and
 * part-declared rules all exchange it.
 */

/** A pin of a placed part. Breadboard holes are pins of the breadboard part. */
export interface PinRef {
  readonly instanceId: string;
  readonly pinId: string;
}

export type IssueSeverity = 'error' | 'warning' | 'info';
export type IssuePhase = 'static' | 'runtime';

export interface IssueMeasurement {
  /** What was measured, e.g. "current". */
  readonly quantity: string;
  readonly value: number;
  readonly limit: number;
  /** SI unit symbol, e.g. "A". */
  readonly unit: string;
}

export interface IssueTargets {
  readonly pins: readonly PinRef[];
  /** Net ids. For issues raised by the solver these are node names. */
  readonly nets: readonly string[];
  /** Part instance ids. For issues raised by the solver these are element ids. */
  readonly parts: readonly string[];
}

export interface Issue {
  /** Unique within one issue list; stable for the same problem on the same targets. */
  readonly id: string;
  readonly ruleId: string;
  readonly severity: IssueSeverity;
  readonly phase: IssuePhase;
  /** What is wrong. */
  readonly title: string;
  /** Where it is and why it matters, with real numbers. */
  readonly explanation: string;
  /** How to fix it. */
  readonly suggestion: string;
  readonly measured?: IssueMeasurement;
  readonly targets: IssueTargets;
  readonly datasheetRef?: string;
}

/**
 * Rule ids raised by the solver itself. `SOLVER-NOT-CONVERGING` is listed in SPEC 10.4;
 * the other three name the causes of a singular system (SPEC 6.2) and are recorded as an
 * addition in docs/DECISIONS.md.
 */
export const SOLVER_RULES = {
  notConverging: 'SOLVER-NOT-CONVERGING',
  voltageLoop: 'SOLVER-VOLTAGE-LOOP',
  currentCutset: 'SOLVER-CURRENT-CUTSET',
  singular: 'SOLVER-SINGULAR',
} as const;

export type SolverRuleId = (typeof SOLVER_RULES)[keyof typeof SOLVER_RULES];

interface IssueInit {
  ruleId: string;
  severity: IssueSeverity;
  phase: IssuePhase;
  title: string;
  explanation: string;
  suggestion: string;
  nets?: readonly string[];
  parts?: readonly string[];
  pins?: readonly PinRef[];
  measured?: IssueMeasurement;
}

/** Builds an issue with a deterministic id derived from its rule and its targets. */
export function createIssue(init: IssueInit): Issue {
  const nets = init.nets ?? [];
  const parts = init.parts ?? [];
  const pins = init.pins ?? [];
  const pinKeys = pins.map((pin) => `${pin.instanceId}.${pin.pinId}`);
  const id = [init.ruleId, parts.join(','), nets.join(','), pinKeys.join(',')].join('|');
  return {
    id,
    ruleId: init.ruleId,
    severity: init.severity,
    phase: init.phase,
    title: init.title,
    explanation: init.explanation,
    suggestion: init.suggestion,
    targets: { pins, nets, parts },
    ...(init.measured === undefined ? {} : { measured: init.measured }),
  };
}
