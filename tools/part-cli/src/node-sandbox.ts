import { Worker } from 'node:worker_threads';
import type { GuestToHost, SandboxWorker } from '@circuit-sim/parts';

/** Starts the sandbox as a Node worker thread, for use with `BehaviorSandbox`. */
export function createNodeSandboxWorker(): SandboxWorker {
  const worker = new Worker(new URL('./sandbox-worker.ts', import.meta.url));
  const adapter: SandboxWorker = {
    postMessage: (message) => {
      worker.postMessage(message);
    },
    terminate: () => {
      void worker.terminate();
    },
    onMessage: null,
    onError: null,
  };
  worker.on('message', (message: GuestToHost) => adapter.onMessage?.(message));
  worker.on('error', (error) => adapter.onError?.(error));
  // The worker keeps the process alive while a script is being checked: unreferenced,
  // Node would exit before the answer came. The tool terminates it when it is done.
  return adapter;
}
