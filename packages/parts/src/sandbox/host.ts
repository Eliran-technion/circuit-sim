import { createIssue, type Issue } from '@circuit-sim/core';
import type { Scalar } from '../types.ts';
import type {
  GuestToHost,
  HostToGuest,
  ScriptCallback,
  ScriptEffect,
  ScriptSnapshot,
} from './protocol.ts';

// The two timer functions every JavaScript host provides. Declared here because this
// package is compiled without DOM or Node typings.
declare function setTimeout(handler: () => void, milliseconds: number): unknown;
declare function clearTimeout(handle: unknown): void;

/** The few things the sandbox needs from a Worker, whichever platform provides it. */
export interface SandboxWorker {
  postMessage(message: HostToGuest): void;
  terminate(): void;
  /** Set by the sandbox; the platform adapter calls it for every message from the worker. */
  onMessage: ((message: GuestToHost) => void) | null;
  /** Set by the sandbox; the platform adapter calls it when the worker fails to start or crashes. */
  onError: ((error: unknown) => void) | null;
}

export interface SandboxOptions {
  /** How long one callback may run before the sandbox is stopped, in milliseconds. Default 200. */
  readonly callbackBudgetMs?: number;
  /** How long a script may take to load, in milliseconds. Default 5000. */
  readonly loadBudgetMs?: number;
}

export type LoadOutcome =
  | { readonly status: 'loaded'; readonly callbacks: readonly ScriptCallback[] }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'timeout' };

export type CallOutcome =
  | {
      readonly status: 'ok';
      readonly effects: readonly ScriptEffect[];
      readonly state: Readonly<Record<string, unknown>>;
      /** What a helper's handler returned. */
      readonly value?: unknown;
    }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'timeout' };

export interface ScriptInit {
  readonly pins: readonly string[];
  readonly props: Readonly<Record<string, Scalar>>;
  readonly seed: number;
  readonly display?: { readonly width: number; readonly height: number };
}

interface Pending {
  readonly settle: (reply: GuestToHost | 'timeout' | { crashed: string }) => void;
  readonly matches: (message: GuestToHost) => boolean;
}

/** Rule ids of the issues the sandbox raises. The first is named in SPEC 9. */
export const SCRIPT_RULES = {
  timeout: 'PART-SCRIPT-TIMEOUT',
  error: 'PART-SCRIPT-ERROR',
} as const;

/**
 * Runs behavior scripts in a dedicated Worker and keeps them on a leash (SPEC 9): one
 * request at a time, each with a time budget. A script that overruns its budget gets the
 * whole Worker terminated, since nothing else can stop a busy thread; the sandbox then
 * refuses further work until it is restarted.
 */
export class BehaviorSandbox {
  private readonly createWorker: () => SandboxWorker;
  private readonly callbackBudgetMs: number;
  private readonly loadBudgetMs: number;
  private worker: SandboxWorker | null = null;
  private ready: Promise<void> = Promise.resolve();
  private pending: Pending | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private nextCallId = 1;
  private stoppedBecause: string | null = null;

  constructor(createWorker: () => SandboxWorker, options: SandboxOptions = {}) {
    this.createWorker = createWorker;
    this.callbackBudgetMs = options.callbackBudgetMs ?? 200;
    this.loadBudgetMs = options.loadBudgetMs ?? 5000;
  }

  /** True after a timeout or a crash, until `restart()`. */
  get stopped(): boolean {
    return this.stoppedBecause !== null;
  }

  private start(): SandboxWorker {
    if (this.worker !== null) return this.worker;
    const worker = this.createWorker();
    let announce: () => void = () => undefined;
    this.ready = new Promise((resolve) => {
      announce = resolve;
    });
    worker.onMessage = (message) => {
      if (message.type === 'ready') {
        announce();
        return;
      }
      if (this.pending?.matches(message) === true) this.pending.settle(message);
    };
    worker.onError = (error) => {
      const reason = error instanceof Error ? error.message : String(error);
      this.stop(`the sandbox worker failed: ${reason}`);
      announce();
      this.pending?.settle({ crashed: reason });
    };
    this.worker = worker;
    return worker;
  }

  private stop(reason: string): void {
    this.worker?.terminate();
    this.worker = null;
    this.stoppedBecause = reason;
  }

  /** Starts a fresh Worker after a timeout or crash. Every script has to be loaded again. */
  restart(): void {
    this.worker?.terminate();
    this.worker = null;
    this.stoppedBecause = null;
  }

  /** Stops the Worker for good. */
  dispose(): void {
    this.stop('the sandbox was closed');
  }

  /** Sends one request and waits for its answer, a timeout or a crash. */
  private request(
    message: HostToGuest,
    matches: (reply: GuestToHost) => boolean,
    budgetMs: number,
  ): Promise<GuestToHost | 'timeout' | { crashed: string }> {
    const run = async (): Promise<GuestToHost | 'timeout' | { crashed: string }> => {
      if (this.stoppedBecause !== null) return { crashed: this.stoppedBecause };
      const worker = this.start();
      return new Promise((resolve) => {
        let timer: unknown;
        const settle = (reply: GuestToHost | 'timeout' | { crashed: string }): void => {
          clearTimeout(timer);
          this.pending = null;
          resolve(reply);
        };
        this.pending = { settle, matches };
        // The budget starts once the worker is up, so its start-up time is not charged to the script.
        void this.ready.then(() => {
          if (this.pending?.settle !== settle) return;
          timer = setTimeout(() => {
            this.stop('a part script ran for too long and the sandbox was stopped');
            settle('timeout');
          }, budgetMs);
          worker.postMessage(message);
        });
      });
    };
    const result = this.queue.then(run, run);
    this.queue = result;
    return result;
  }

  /** Loads a part's script for one instance and reports which callbacks it defines. */
  async load(key: string, source: string, init: ScriptInit): Promise<LoadOutcome> {
    const reply = await this.request(
      { type: 'load', key, source, ...init },
      (message) =>
        (message.type === 'loaded' || message.type === 'loadFailed') && message.key === key,
      this.loadBudgetMs,
    );
    if (reply === 'timeout') return { status: 'timeout' };
    if ('crashed' in reply) return { status: 'error', message: reply.crashed };
    if (reply.type === 'loaded') return { status: 'loaded', callbacks: reply.callbacks };
    return {
      status: 'error',
      message: reply.type === 'loadFailed' ? reply.message : 'unexpected reply',
    };
  }

  /** Runs one callback of a loaded script and returns what it asked for. */
  async call(
    key: string,
    callback: ScriptCallback | 'timer' | 'helper',
    args: readonly unknown[],
    snapshot: ScriptSnapshot,
  ): Promise<CallOutcome> {
    const id = this.nextCallId++;
    const reply = await this.request(
      { type: 'call', id, key, callback, args, snapshot },
      (message) => (message.type === 'result' || message.type === 'failure') && message.id === id,
      this.callbackBudgetMs,
    );
    if (reply === 'timeout') return { status: 'timeout' };
    if ('crashed' in reply) return { status: 'error', message: reply.crashed };
    if (reply.type === 'result') {
      return {
        status: 'ok',
        effects: reply.effects,
        state: reply.state,
        ...(reply.value === undefined ? {} : { value: reply.value }),
      };
    }
    return {
      status: 'error',
      message: reply.type === 'failure' ? reply.message : 'unexpected reply',
    };
  }

  /** Forgets a loaded script. */
  unload(key: string): void {
    this.worker?.postMessage({ type: 'unload', key });
  }
}

/** The issue for a script that failed or overran, in the words of SPEC 10.1. */
export function scriptIssue(
  instanceId: string,
  outcome: { readonly status: 'timeout' } | { readonly status: 'error'; readonly message: string },
  during: string,
): Issue {
  if (outcome.status === 'timeout') {
    return createIssue({
      ruleId: SCRIPT_RULES.timeout,
      severity: 'error',
      phase: 'runtime',
      title: `The script of ${instanceId} ran for too long`,
      explanation: `The behavior script of ${instanceId} did not finish ${during} within its time budget, so it was stopped. It probably contains a loop that never ends.`,
      suggestion: 'Check the loops in the part script, or replace the part.',
      parts: [instanceId],
    });
  }
  return createIssue({
    ruleId: SCRIPT_RULES.error,
    severity: 'error',
    phase: 'runtime',
    title: `The script of ${instanceId} failed`,
    explanation: `The behavior script of ${instanceId} stopped with an error ${during}: ${outcome.message}`,
    suggestion: 'Fix the error in the part script, or replace the part.',
    parts: [instanceId],
  });
}
