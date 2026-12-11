import { SimulationServer, type ClientMessage } from '@circuit-sim/sim';

/**
 * The simulation's own thread (SPEC 4.1: "Simulation runs in a Web Worker; the UI thread
 * only renders snapshots"). Everything of substance is in `SimulationServer`; this file
 * only connects it to the Worker's clock and message port.
 */
const server = new SimulationServer({
  now: () => performance.now(),
  post: (message) => {
    self.postMessage(message);
  },
  defer: (callback) => {
    setTimeout(callback, 0);
  },
});

self.onmessage = (event: MessageEvent<ClientMessage>) => {
  server.receive(event.data);
};
