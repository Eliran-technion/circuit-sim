import { createIssue, type Issue } from '@circuit-sim/core';
import type { ExpressionScope, WindowState } from './expression/compile.ts';
import { formatQuantity, quantityName } from './format.ts';
import type { LoadedRule } from './loader.ts';
import type { PartInstance } from './model/instance.ts';

interface Watched {
  readonly loaded: LoadedRule;
  readonly whenWindows: WindowState[];
  readonly measureWindows: WindowState[];
  /** Simulation time at which the condition became true, or null while it is false. */
  activeSince: number | null;
}

/**
 * Evaluates the rules a part declares for itself (SPEC 10.3) and turns the ones that
 * fire into issues with real numbers in them.
 *
 * This is the part-rule half of the rule engine. The generic static and runtime rules
 * are in `core` (`erc/`); what a rule's `effect` does to the part once the rule has held
 * for long enough is applied by the simulation (`PartInstance.failAs`, SPEC 11).
 */
export class RuleMonitor {
  private readonly instance: PartInstance;
  private readonly scope: () => Partial<ExpressionScope>;
  private readonly watched: Watched[];
  private readonly everRaised = new Map<string, Issue>();
  private readonly current = new Map<string, Issue>();

  /**
   * @param scope Returns what the rules are evaluated against: the part's own scope,
   *   plus the topology functions when static rules are to be checked.
   */
  constructor(instance: PartInstance, scope: () => Partial<ExpressionScope>) {
    this.instance = instance;
    this.scope = scope;
    this.watched = instance.part.rules.map((loaded) => ({
      loaded,
      whenWindows: loaded.when.createWindows(),
      measureWindows: loaded.measure?.createWindows() ?? [],
      activeSince: null,
    }));
  }

  /** Issues whose condition holds right now. */
  get active(): readonly Issue[] {
    return [...this.current.values()];
  }

  /** Every issue raised since the monitor was created, by rule id. */
  get raised(): ReadonlyMap<string, Issue> {
    return this.everRaised;
  }

  /** How long a rule's condition has held without interruption, in seconds. */
  activeFor(ruleId: string, now: number): number {
    const since = this.watched.find((entry) => entry.loaded.rule.id === ruleId)?.activeSince;
    return since === null || since === undefined ? 0 : now - since;
  }

  /** Checks the rules that need no simulation. Call once the wiring is known. */
  checkStatic(): Issue[] {
    return this.evaluate('static', 0);
  }

  /** Checks the runtime rules against the solution just accepted. Call after every step. */
  step(time: number): Issue[] {
    return this.evaluate('runtime', time);
  }

  private evaluate(phase: 'static' | 'runtime', time: number): Issue[] {
    const scope = this.scope();
    const raisedNow: Issue[] = [];
    for (const entry of this.watched) {
      const { rule, when, measure, limit } = entry.loaded;
      if (rule.phase !== phase) continue;
      // The measurement is evaluated on every step so that its averages have history.
      const value = measure?.number(scope, entry.measureWindows);
      if (!when.boolean(scope, entry.whenWindows)) {
        entry.activeSince = null;
        this.current.delete(rule.id);
        continue;
      }
      entry.activeSince ??= time;
      const unit = rule.measure?.unit ?? '';
      const limitValue =
        rule.measure === undefined
          ? undefined
          : typeof rule.measure.limit === 'number'
            ? rule.measure.limit
            : limit?.number(scope);
      const explanation = rule.explanation
        .replaceAll('{value}', value === undefined ? '' : formatQuantity(value, unit))
        .replaceAll('{limit}', limitValue === undefined ? '' : formatQuantity(limitValue, unit));
      const issue = createIssue({
        ruleId: rule.id,
        severity: rule.severity,
        phase: rule.phase,
        title: rule.title,
        explanation,
        suggestion: rule.suggestion,
        parts: [this.instance.instanceId],
        // An expression may also read a node inside the model; only real pins are places.
        pins: [...when.analysis.pins]
          .filter((pinId) => this.instance.part.pinIds.has(pinId))
          .map((pinId) => ({ instanceId: this.instance.instanceId, pinId })),
        ...(value === undefined || limitValue === undefined
          ? {}
          : { measured: { quantity: quantityName(unit), value, limit: limitValue, unit } }),
      });
      if (!this.current.has(rule.id)) raisedNow.push(issue);
      this.current.set(rule.id, issue);
      this.everRaised.set(rule.id, issue);
    }
    return raisedNow;
  }
}
