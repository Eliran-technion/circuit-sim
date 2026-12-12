import { BehaviorSandbox, type GuestToHost, type SandboxWorker } from '@circuit-sim/parts';

/** Starts the script thread as a module Worker of its own. */
function createScriptWorker(): SandboxWorker {
  const worker = new Worker(new URL('./script.worker.ts', import.meta.url), {
    type: 'module',
    name: 'part scripts',
  });
  const adapter: SandboxWorker = {
    postMessage: (message) => {
      worker.postMessage(message);
    },
    terminate: () => {
      worker.terminate();
    },
    onMessage: null,
    onError: null,
  };
  worker.onmessage = (event: MessageEvent<GuestToHost>) => {
    adapter.onMessage?.(event.data);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    adapter.onError?.(new Error(event.message || 'the script sandbox could not start'));
  };
  return adapter;
}

/**
 * A sandbox for part scripts (SPEC 9), or none where this browser has no Workers: parts
 * with a script are then reported as not simulated. The thread starts with the first
 * script, so a circuit without scripts costs nothing.
 */
export function createScriptSandbox(): BehaviorSandbox | undefined {
  if (typeof Worker !== 'function') return undefined;
  return new BehaviorSandbox(createScriptWorker);
}
