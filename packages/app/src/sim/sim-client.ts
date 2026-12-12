import { SimulationServer, type ClientMessage, type Frame, type Project } from '@circuit-sim/sim';
import { lookupPart } from '../library/catalog.ts';

/** A way to reach a simulation, wherever it runs. */
interface Transport {
  send(message: ClientMessage): void;
  close(): void;
}

function workerTransport(
  onFrame: (frame: Frame) => void,
  onCrash: (reason: string) => void,
): Transport {
  const worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<Frame>) => {
    onFrame(event.data);
  };
  worker.onerror = (event) => {
    onCrash(event.message);
  };
  return {
    send: (message) => {
      worker.postMessage(message);
    },
    close: () => {
      worker.terminate();
    },
  };
}

/**
 * The same simulation on the page's own thread, for the rare browser without module
 * Workers and for the unit tests. Messages are copied as a Worker would copy them.
 */
function localTransport(onFrame: (frame: Frame) => void): Transport {
  let open = true;
  const server = new SimulationServer({
    now: () => performance.now(),
    post: (frame) => {
      if (open) onFrame(frame);
    },
    defer: (callback) => {
      if (open) setTimeout(callback, 0);
    },
  });
  return {
    send: (message) => {
      server.receive(structuredClone(message));
    },
    close: () => {
      open = false;
      server.receive({ type: 'reset' });
    },
  };
}

/**
 * The page's end of the simulation: it sends the project and the commands, and hands
 * every frame that comes back to `onFrame`.
 */
export class SimClient {
  private readonly transport: Transport;
  /** The definitions the simulation already has. A part replaced in the library is another object. */
  private readonly known = new WeakSet<object>();

  constructor(onFrame: (frame: Frame) => void, onCrash: (reason: string) => void) {
    let transport: Transport;
    try {
      transport =
        typeof Worker === 'function' ? workerTransport(onFrame, onCrash) : localTransport(onFrame);
    } catch {
      transport = localTransport(onFrame);
    }
    this.transport = transport;
  }

  /** Sends the project, preceded by the definition of any part the simulation has not seen. */
  sendProject(project: Project): void {
    const definitions = [];
    for (const part of project.parts) {
      const definition = lookupPart(part.partId)?.definition;
      if (definition === undefined || this.known.has(definition)) continue;
      this.known.add(definition);
      definitions.push(definition);
    }
    if (definitions.length > 0) this.transport.send({ type: 'definitions', definitions });
    this.transport.send({ type: 'project', project });
  }

  command(type: 'run' | 'pause' | 'step' | 'reset'): void {
    this.transport.send({ type });
  }

  /** Text for a board's serial port, from the Serial Monitor. */
  sendSerial(instanceId: string, text: string): void {
    this.transport.send({ type: 'serialInput', instanceId, text });
  }

  /** The reset button of a board. */
  resetBoard(instanceId: string): void {
    this.transport.send({ type: 'boardReset', instanceId });
  }

  close(): void {
    this.transport.close();
  }
}
