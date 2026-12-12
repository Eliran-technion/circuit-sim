import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestSandbox } from '../../tests/support/node-sandbox.ts';
import { loadPart, loadPartFromText, type LoadedPart } from '../loader.ts';
import type { BehaviorSandbox } from '../sandbox/host.ts';
import { runSelfTestsAsync, type SelfTestResult } from '../selftest.ts';
import type { PartDefinition, SelfTest } from '../types.ts';
import { stripJsonComments } from '../validation/comments.ts';

const DHT22_TEXT = readFileSync(
  new URL('../../../../docs/part-examples/sensor-dht22.part.jsonc', import.meta.url),
  'utf8',
);
const DHT22 = JSON.parse(stripJsonComments(DHT22_TEXT)) as PartDefinition;

let sandbox: BehaviorSandbox | undefined;
afterEach(() => {
  sandbox?.dispose();
  sandbox = undefined;
});

function load(definition: PartDefinition): LoadedPart {
  const result = loadPart(definition);
  if (!result.ok) throw new Error(JSON.stringify(result.errors, null, 2));
  return result.part;
}

async function run(part: LoadedPart): Promise<SelfTestResult[]> {
  sandbox = createTestSandbox({ callbackBudgetMs: 2000 });
  return runSelfTestsAsync(part, sandbox);
}

function explain(results: readonly SelfTestResult[]): string {
  return results
    .map(
      (result) =>
        `${result.name}: ${result.status} ${result.message ?? ''} ${result.expectations
          .map((e) => `[${e.passed ? 'ok' : 'FAIL'}] ${e.subject} ${e.detail}`)
          .join('; ')}`,
    )
    .join('\n');
}

/** A test part with a supply, a ground and logic pins, and the given script. */
function busPart(script: string, pins: readonly string[], selfTests: SelfTest[]): PartDefinition {
  return {
    ...DHT22,
    id: 'test-bus-part',
    meta: { ...DHT22.meta, name: 'Bus test part' },
    controls: [],
    pins: [
      { ...DHT22.pins[0], id: 'VCC', name: 'VCC', number: '1', position: { x: 1.27, y: 23.4 } },
      { ...DHT22.pins[3], id: 'GND', name: 'GND', number: '2', position: { x: 3.81, y: 23.4 } },
      ...pins.map((id, k) => ({
        ...DHT22.pins[1],
        id,
        name: id,
        number: String(k + 3),
        position: { x: 6.35 + 2.54 * (k % 3), y: 23.4 - 2.54 * Math.floor(k / 3) },
      })),
    ] as PartDefinition['pins'],
    model: { kind: 'behavioral', language: 'js', source: script },
    selfTests,
  };
}

/** A 5 V supply, pull-ups on the named lines, the part under test and a test master. */
function benchWithMaster(
  name: string,
  lines: readonly string[],
  master: string,
  expect: SelfTest['expect'],
  runFor: number,
  pullUps: readonly string[] = lines,
): SelfTest {
  return {
    name,
    circuit: {
      parts: [
        { ref: 'G', primitive: 'ground' },
        { ref: 'V1', primitive: 'vsource', params: { v: 5 } },
        ...pullUps.map((line) => ({
          ref: `R${line}`,
          primitive: 'resistor',
          params: { r: 4700 },
        })),
        { ref: 'DUT', self: true },
        { ref: 'M', master: { pins: [...lines], source: master } },
      ],
      nets: [
        ['V1.+', 'DUT.VCC', ...pullUps.map((line) => `R${line}.1`)],
        ['V1.-', 'DUT.GND', 'G.gnd'],
        ...lines.map((line) => [
          `DUT.${line}`,
          `M.${line}`,
          ...(pullUps.includes(line) ? [`R${line}.2`] : []),
        ]),
      ],
    },
    runFor,
    expect,
  };
}

describe('scripted parts in self-tests', () => {
  it('runs the DHT22 example: idle, it lets go of DATA', async () => {
    const results = await run(load(DHT22));
    expect(
      results.map((result) => result.status),
      explain(results),
    ).toEqual(['passed']);
  });

  it('answers a test master that asks the DHT22 for a reading', async () => {
    const master = `
      export default {
        init(ctx) {
          const data = ctx.pin('DATA');
          data.mode('open_drain');
          data.write(true);
          data.watch({ edge: 'both' });
          ctx.state.edges = [];
          // Idle high, then the start signal: low for 1 ms.
          ctx.after(0.0001, (c) => c.pin('DATA').write(false));
          ctx.after(0.0011, (c) => c.pin('DATA').write(true));
        },
        onPinChange(ctx) {
          ctx.state.edges.push([ctx.time, ctx.pin('DATA').read()]);
          const edges = ctx.state.edges;
          // A bit is the length of the high time after each low: 26 us is 0, 70 us is 1.
          const highs = [];
          for (let k = 1; k < edges.length; k++) {
            if (edges[k][1] === false && edges[k - 1][1] === true && edges[k - 1][0] > 0.00115) {
              highs.push(edges[k][0] - edges[k - 1][0]);
            }
          }
          // The first high is the 80 us answer; then 40 data bits.
          if (highs.length < 41) return;
          const bits = highs.slice(1, 41).map((t) => (t > 48e-6 ? 1 : 0));
          const bytes = [];
          for (let b = 0; b < 5; b++) {
            let value = 0;
            for (let k = 0; k < 8; k++) value = (value << 1) | bits[b * 8 + k];
            bytes.push(value);
          }
          ctx.state.humidity = ((bytes[0] << 8) | bytes[1]) / 10;
          const t = (bytes[2] << 8) | bytes[3];
          ctx.state.temperature = (t & 0x8000 ? -(t & 0x7fff) : t) / 10;
          ctx.state.checksumOk = ((bytes[0] + bytes[1] + bytes[2] + bytes[3]) & 255) === bytes[4] ? 1 : 0;
        },
      };`;
    const part = load({
      ...DHT22,
      selfTests: [
        {
          ...benchWithMaster(
            'Answers a request',
            ['DATA'],
            master,
            [
              { expr: 'master.humidity', min: 61.2, max: 61.2 },
              { expr: 'master.temperature', min: -7.4, max: -7.4 },
              { expr: 'master.checksumOk', min: 1, max: 1 },
            ],
            0.008,
          ),
          controls: { temperature: -7.4, humidity: 61.2 },
        },
      ],
    });
    const results = await run(part);
    expect(
      results.map((result) => result.status),
      explain(results),
    ).toEqual(['passed']);
  });

  it('decodes I2C writes and answers reads, and ignores another address', async () => {
    const device = `
      export default {
        init(ctx) {
          ctx.state.registers = [0, 0, 0, 0];
          ctx.state.pointer = 0;
          ctx.i2c.device(0x50, {
            onWrite(byte, index) {
              if (index === 0) { ctx.state.pointer = byte & 3; return; }
              ctx.state.registers[ctx.state.pointer] = byte;
              if (ctx.state.pointer === 1) ctx.state.stored = byte;
              ctx.state.pointer = (ctx.state.pointer + 1) & 3;
            },
            onRead() {
              const value = ctx.state.registers[ctx.state.pointer];
              ctx.state.pointer = (ctx.state.pointer + 1) & 3;
              return value;
            },
          });
        },
        onReset(ctx) {},
      };`;
    const master = `
      export default {
        init(ctx) {
          const bus = ctx.i2c.master({ frequency: 100000 });
          bus.write(0x50, [1, 0xab, 0x5c], (ack) => {
            ctx.state.writeAck = ack ? 1 : 0;
            bus.transfer(0x50, [1], 2, (bytes, ack2) => {
              ctx.state.first = bytes[0];
              ctx.state.second = bytes[1];
              ctx.state.readAck = ack2 ? 1 : 0;
              bus.write(0x51, [7], (ack3) => { ctx.state.otherAck = ack3 ? 1 : 0; });
            });
          });
        },
      };`;
    const part = load(
      busPart(
        device,
        ['SDA', 'SCL'],
        [
          benchWithMaster(
            'Register write and read back',
            ['SDA', 'SCL'],
            master,
            [
              { expr: 'master.writeAck', min: 1, max: 1 },
              { expr: 'master.first', min: 171, max: 171 },
              { expr: 'master.second', min: 92, max: 92 },
              { expr: 'master.readAck', min: 1, max: 1 },
              { expr: 'master.otherAck', min: 0, max: 0 },
              { expr: 'state.stored', min: 171, max: 171 },
            ],
            0.002,
          ),
        ],
      ),
    );
    const results = await run(part);
    expect(
      results.map((result) => result.status),
      explain(results),
    ).toEqual(['passed']);
  });

  it('exchanges SPI bytes in mode 0', async () => {
    const device = `
      export default {
        init(ctx) {
          ctx.state.seen = 0;
          ctx.spi.device({ onTransfer(byte) { ctx.state.seen += 1; ctx.state.last = byte; return byte ^ 0xff; } });
        },
      };`;
    const master = `
      export default {
        init(ctx) {
          ctx.spi.master({ frequency: 500000 }).transfer([0x0f, 0x55, 0x00], (bytes) => {
            ctx.state.a = bytes[0];
            ctx.state.b = bytes[1];
            ctx.state.c = bytes[2];
          });
        },
      };`;
    const part = load(
      busPart(
        device,
        ['CS', 'SCK', 'MOSI', 'MISO'],
        [
          benchWithMaster(
            'Three bytes',
            ['CS', 'SCK', 'MOSI', 'MISO'],
            master,
            [
              { expr: 'master.a', min: 255, max: 255 },
              { expr: 'master.b', min: 240, max: 240 },
              { expr: 'master.c', min: 170, max: 170 },
              { expr: 'state.seen', min: 3, max: 3 },
              { expr: 'state.last', min: 0, max: 0 },
            ],
            0.0002,
            [],
          ),
        ],
      ),
    );
    const results = await run(part);
    expect(
      results.map((result) => result.status),
      explain(results),
    ).toEqual(['passed']);
  });

  it('measures PWM without changing which edges the script asked for', async () => {
    // 1 kHz, a quarter of each period high, from 0.1 ms on.
    const device = `
      function cycle(c) {
        c.pin('P').write(true);
        c.after(0.00025, (d) => d.pin('P').write(false));
        c.after(0.001, cycle);
      }
      export default {
        init(ctx) {
          ctx.pin('P').mode('output');
          ctx.pin('P').write(false);
          ctx.after(0.0001, cycle);
        },
      };`;
    const master = `
      export default {
        init(ctx) {
          ctx.pin('P').watch({ edge: 'rising' });
          ctx.state.calls = 0;
        },
        onPinChange(ctx) {
          const measured = ctx.pwm('P');
          ctx.state.calls += 1;
          ctx.state.frequency = measured.frequency;
          ctx.state.duty = measured.duty;
        },
      };`;
    const part = load(
      busPart(
        device,
        ['P'],
        [
          benchWithMaster(
            'PWM',
            ['P'],
            master,
            [
              { expr: 'master.calls', min: 6, max: 6 },
              { expr: 'master.frequency', min: 999.9, max: 1000.1 },
              { expr: 'master.duty', min: 0.2499, max: 0.2501 },
            ],
            0.0055,
            [],
          ),
        ],
      ),
    );
    const results = await run(part);
    expect(
      results.map((result) => result.status),
      explain(results),
    ).toEqual(['passed']);
  });

  it('receives and sends UART bytes', async () => {
    const device = `
      export default {
        init(ctx) {
          const port = ctx.uart({ baud: 115200, onByte(byte) { ctx.state.count = (ctx.state.count || 0) + 1; port.write(byte + 1); } });
        },
      };`;
    const master = `
      export default {
        init(ctx) {
          ctx.state.text = '';
          ctx.state.sum = 0;
          const port = ctx.uart({ rx: 'RX', tx: 'TX', baud: 115200, onByte(byte) { ctx.state.sum += byte; ctx.state.got = (ctx.state.got || 0) + 1; } });
          port.write('AB');
        },
      };`;
    const swapped: SelfTest = {
      ...benchWithMaster(
        'Echo plus one',
        ['RX', 'TX'],
        master,
        [
          { expr: 'state.count', min: 2, max: 2 },
          { expr: 'master.got', min: 2, max: 2 },
          { expr: 'master.sum', min: 133, max: 133 },
        ],
        0.0006,
        [],
      ),
    };
    // Cross the lines: the master's TX to the part's RX and back.
    swapped.circuit.nets = [
      ['V1.+', 'DUT.VCC'],
      ['V1.-', 'DUT.GND', 'G.gnd'],
      ['DUT.RX', 'M.TX'],
      ['DUT.TX', 'M.RX'],
    ];
    const results = await run(load(busPart(device, ['RX', 'TX'], [swapped])));
    expect(
      results.map((result) => result.status),
      explain(results),
    ).toEqual(['passed']);
  });

  it('reports a script that throws as an error of the test, in its own words', async () => {
    const device = `export default { init(ctx) { throw new Error('the sensor is not ready'); } };`;
    const part = load(
      busPart(
        device,
        ['IO'],
        [
          benchWithMaster(
            'Throws',
            ['IO'],
            'export default { init(ctx) {} };',
            [{ expr: "V('DUT.IO')", min: 0 }],
            0.0001,
          ),
        ],
      ),
    );
    const results = await run(part);
    expect(results[0]?.status).toBe('error');
    expect(results[0]?.message).toMatch(/the sensor is not ready/);
  });

  it('checks a test master when the part loads', () => {
    const text = JSON.stringify(
      busPart(
        'export default {};',
        ['IO'],
        [
          benchWithMaster(
            'No callbacks',
            ['IO'],
            'const x = 1;',
            [{ expr: 'master.x', min: 0 }],
            0,
          ),
        ],
      ),
    );
    const result = loadPartFromText(text);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((error) => error.message).join(' ')).toMatch(/export default/);
    }
  });
});
