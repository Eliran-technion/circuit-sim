import { Worker } from 'node:worker_threads';
import {
  BehaviorSandbox,
  type SandboxOptions,
  type SandboxWorker,
} from '../../src/sandbox/host.ts';
import type { GuestToHost } from '../../src/sandbox/protocol.ts';

/** Starts the real guest in a Node worker thread. */
export function createNodeGuestWorker(): SandboxWorker {
  const worker = new Worker(new URL('./node-guest-worker.ts', import.meta.url));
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
  return adapter;
}

/** A sandbox for scripts in tests. Dispose of it when done. */
export function createTestSandbox(options?: SandboxOptions): BehaviorSandbox {
  return new BehaviorSandbox(createNodeGuestWorker, options);
}
