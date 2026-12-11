/** Entry point of the sandbox worker thread used by the tests of this package. */
import { parentPort } from 'node:worker_threads';
import { startGuest } from '../../src/sandbox/guest.ts';
import type { HostToGuest } from '../../src/sandbox/protocol.ts';

const port = parentPort;
if (port === null) throw new Error('node-guest-worker.ts must be started as a worker thread.');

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
