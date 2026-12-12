import { startGuest, type HostToGuest } from '@circuit-sim/parts';

/**
 * The thread that part scripts run in (SPEC 9). The guest locks it down before the first
 * script loads, which removes postMessage from the global scope; the two ways to talk to
 * the simulation are taken first, so that only this file can use them.
 */
const post = self.postMessage.bind(self);
const listen = self.addEventListener.bind(self);

startGuest({
  post: (message) => {
    post(message);
  },
  onMessage: (handler) => {
    listen('message', (event: MessageEvent<HostToGuest>) => {
      handler(event.data);
    });
  },
});
