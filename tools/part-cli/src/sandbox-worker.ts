/**
 * Entry point of the sandbox worker thread under Node. It hands the message port to the
 * guest, which locks the thread down before any part script is loaded.
 */
import { parentPort } from 'node:worker_threads';
import { startGuest, type HostToGuest } from '@circuit-sim/parts';

const port = parentPort;
if (port === null) throw new Error('sandbox-worker.ts must be started as a worker thread.');

startGuest({
  post: (message) => {
    port.postMessage(message);
  },
  onMessage: (handler) => {
    port.on('message', (message: HostToGuest) => {
      handler(message);
    });
  },
});
