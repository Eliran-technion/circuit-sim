import { SimulationServer, type ClientMessage } from '@circuit-sim/sim';
import { createScriptSandbox } from './script-sandbox.ts';

/**
 * The simulation's own thread (SPEC 4.1: "Simulation runs in a Web Worker; the UI thread
 * only renders snapshots"). Everything of substance is in `SimulationServer`; this file
 * only connects it to the Worker's clock and message port, and gives it a thread of its
 * own for part scripts (SPEC 9), started from here.
 */
const sandbox = createScriptSandbox();
const server = new SimulationServer(
  {
    now: () => performance.now(),
    post: (message) => {
      self.postMessage(message);
    },
    defer: (callback) => {
      setTimeout(callback, 0);
    },
    // Thrown again outside the run loop: the page hears of it as a crash of this thread
    // and says so, and the browser's console keeps the stack.
    fail: (error) => {
      setTimeout(() => {
        throw error instanceof Error ? error : new Error(String(error));
      }, 0);
    },
  },
  sandbox === undefined ? {} : { sandbox },
);

self.onmessage = (event: MessageEvent<ClientMessage>) => {
  server.receive(event.data);
};
