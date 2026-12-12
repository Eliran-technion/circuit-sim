import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { BehaviorSandbox } from '@circuit-sim/parts';
import { createTestSandbox } from '../../../parts/tests/support/node-sandbox.ts';
import {
  Simulation,
  addPart,
  addWire,
  checkProject,
  createProject,
  setPanelPin,
  type FirmwareData,
  type Project,
} from '../index.ts';
import { definitionOf, lookup } from '../../tests/support/library.ts';

/** SPEC 18, milestone M9: boards in a project, running a program, a sketch or a pin panel. */

function hex(name: string): string {
  return readFileSync(
    fileURLToPath(
      new URL(`../../../../e2e/fixtures/firmware/${name}/${name}.hex`, import.meta.url),
    ),
    'utf8',
  );
}

function wire(project: Project, from: string, to: string): Project {
  const ref = (key: string) => {
    const [instanceId = '', pinId = ''] = key.split('.');
    return { instanceId, pinId };
  };
  return addWire(project, ref(from), ref(to), '#1565c0').project;
}

function place(project: Project, partId: string, x: number, props = {}): Project {
  return addPart(project, definitionOf(partId), { x, y: 0 }, { props }).project;
}

function withFirmware(project: Project, firmware: FirmwareData): Project {
  return { ...project, firmware };
}

/** An Uno with a red LED and its resistor from D13 to ground. */
function unoWithLed(): Project {
  let project = place(createProject('p'), 'arduino-uno-r3', 0);
  project = place(project, 'resistor', 100, { resistance: 220 });
  project = place(project, 'led-5mm-red', 140);
  project = wire(project, 'U1.D13', 'R1.1');
  project = wire(project, 'R1.2', 'LED1.A');
  return wire(project, 'LED1.K', 'U1.GND1');
}

async function sample(
  simulation: Simulation,
  seconds: number,
  every: number,
  read: () => number,
): Promise<number[]> {
  const values: number[] = [];
  const end = simulation.time + seconds;
  while (simulation.time < end - 1e-9) {
    expect(await simulation.advanceAsync(simulation.time + every)).toBe(true);
    values.push(read());
  }
  return values;
}

let sandbox: BehaviorSandbox | undefined;
afterEach(() => {
  sandbox?.dispose();
  sandbox = undefined;
});

describe('a board running its program', () => {
  it('blinks an LED wired to D13 and prints on its serial port', async () => {
    const project = withFirmware(unoWithLed(), {
      files: [],
      program: { name: 'blink.hex', hex: hex('blink') },
    });
    const simulation = new Simulation(project, lookup);
    expect(simulation.unsupported).toEqual([]);

    const current = () => simulation.snapshot().parts.LED1?.currents.A ?? 0;
    const values = await sample(simulation, 1.2, 0.05, current);
    const on = values.map((value) => value > 5e-3);

    // 250 ms on, 250 ms off: five samples each way.
    expect(on.filter(Boolean).length).toBeGreaterThanOrEqual(10);
    expect(on.filter((value) => !value).length).toBeGreaterThanOrEqual(10);
    expect(Math.max(...values)).toBeGreaterThan(10e-3);
    expect(Math.max(...values)).toBeLessThan(16e-3);
    expect(simulation.snapshot().parts.U1?.board).toEqual({ mode: 'program' });
    expect(simulation.takeSerial()).toEqual({ U1: 'blink started\r\n' });
    expect(simulation.takeSerial()).toEqual({});
  });

  it('starts its program again at the reset button, the circuit running on', async () => {
    const project = withFirmware(unoWithLed(), {
      files: [],
      program: { name: 'blink.hex', hex: hex('blink') },
    });
    const simulation = new Simulation(project, lookup);
    expect(await simulation.advanceAsync(0.1)).toBe(true);
    await simulation.resetBoard('U1');
    expect(await simulation.advanceAsync(0.2)).toBe(true);

    expect(simulation.takeSerial()).toEqual({ U1: 'blink started\r\nblink started\r\n' });
    expect(simulation.time).toBeCloseTo(0.2, 9);
  });

  it('talks to a scripted OLED display over I2C and gets a picture on it', async () => {
    let project = place(createProject('p'), 'arduino-uno-r3', 0);
    project = place(project, 'ssd1306-oled', 100);
    project = wire(project, 'U1.5V', 'U2.VCC');
    project = wire(project, 'U1.GND2', 'U2.GND');
    project = wire(project, 'U1.A4', 'U2.SDA');
    project = wire(project, 'U1.A5', 'U2.SCL');
    project = withFirmware(project, { files: [], program: { name: 'oled.hex', hex: hex('oled') } });
    sandbox = createTestSandbox();
    const simulation = new Simulation(project, lookup, {}, sandbox);

    expect(await simulation.advanceAsync(0.4)).toBe(true);

    const serial = simulation.takeSerial().U1 ?? '';
    expect(serial).toContain('oled found');
    expect(serial).toMatch(/picture 1\r\n/);
    const screen = simulation.snapshot().parts.U2?.screen;
    expect(screen?.width).toBe(128);
    expect(screen?.pixels.some((value, index) => index % 4 === 0 && value > 128)).toBe(true);
  });

  it('sweeps a servo with the Servo library, the horn following the pulses', async () => {
    let project = place(createProject('p'), 'arduino-uno-r3', 0);
    project = place(project, 'servo-sg90', 100);
    project = wire(project, 'U1.5V', 'MOT1.VCC');
    project = wire(project, 'U1.GND2', 'MOT1.GND');
    project = wire(project, 'U1.D9', 'MOT1.SIG');
    project = withFirmware(project, {
      files: [],
      program: { name: 'servo_sweep.hex', hex: hex('servo_sweep') },
    });
    sandbox = createTestSandbox();
    const simulation = new Simulation(project, lookup, {}, sandbox);
    const horn = () => Number(simulation.snapshot().parts.MOT1?.solids[0] ?? 0) + 90;

    expect(await simulation.advanceAsync(0.2)).toBe(true);
    const early = horn();
    expect(await simulation.advanceAsync(0.6)).toBe(true);
    const later = horn();
    const angles = [...(simulation.takeSerial().U1 ?? '').matchAll(/angle (\d+)/g)].map((m) =>
      Number(m[1]),
    );

    expect(angles.slice(0, 4)).toEqual([0, 10, 20, 30]);
    expect(later).toBeGreaterThan(early + 50);
    // The last angle the sketch asked for, within the servo's 0.5 to 2.4 ms reading of it.
    expect(Math.abs(later - (angles.at(-1) ?? 0))).toBeLessThan(15);
    expect(simulation.snapshot().issues.map((issue) => issue.ruleId)).not.toContain(
      'SERVO-UNDERVOLTAGE',
    );
  });

  it('reports a program that cannot be read, and leaves the pins to the panel', () => {
    const project = withFirmware(unoWithLed(), {
      files: [],
      program: { name: 'broken.hex', hex: ':100000000C9434000C9446000C9446000C944600FF\n' },
    });
    const simulation = new Simulation(project, lookup);
    const issue = simulation
      .snapshot()
      .issues.find((entry) => entry.ruleId === 'MCU-PROGRAM-INVALID');

    expect(issue?.explanation).toBe(
      'broken.hex, line 1: the checksum does not match: the file is damaged.',
    );
    expect(simulation.snapshot().parts.U1?.board?.mode).toBe('panel');
  });
});

describe('a board in scripted mode', () => {
  it('runs an Arduino-like JavaScript sketch, delays and all', async () => {
    const sketch = `
let count = 0;
function setup() {
  pinMode(13, OUTPUT);
  Serial.begin(9600);
  Serial.println("scripted");
}
async function loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  await delay(100);
  digitalWrite(LED_BUILTIN, LOW);
  await delay(100);
  count++;
  Serial.println(count);
}`;
    const project = withFirmware(unoWithLed(), {
      files: [{ name: 'sketch.js', content: sketch }],
      mode: 'scripted',
    });
    sandbox = createTestSandbox();
    const simulation = new Simulation(project, lookup, {}, sandbox);

    const values = await sample(simulation, 0.5, 0.025, () =>
      Number((simulation.snapshot().parts.LED1?.currents.A ?? 0) > 5e-3),
    );

    expect(simulation.snapshot().issues).toEqual([]);
    expect(values.slice(0, 8)).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
    expect(simulation.snapshot().parts.U1?.board).toEqual({ mode: 'scripted' });
    expect(simulation.takeSerial().U1).toBe('scripted\r\n1\r\n2\r\n');
  });

  it('refuses to drive an input-only pin of the ESP32', async () => {
    const sketch = `function setup() { pinMode(34, OUTPUT); digitalWrite(34, HIGH); }`;
    let project = place(createProject('p'), 'esp32-devkit-v1', 0);
    project = withFirmware(project, {
      files: [{ name: 'sketch.js', content: sketch }],
      mode: 'scripted',
    });
    sandbox = createTestSandbox();
    const simulation = new Simulation(project, lookup, {}, sandbox);
    expect(await simulation.advanceAsync(0.01)).toBe(true);

    const issue = simulation
      .snapshot()
      .issues.find((entry) => entry.ruleId === 'MCU-PIN-CAPABILITY');
    expect(issue?.title).toBe('D34 cannot be an output');
  });
});

describe('a board without code: the pin panel', () => {
  it('drives a pin at the level it is set to, and reads it back', async () => {
    let project = unoWithLed();
    project = {
      ...project,
      parts: project.parts.map((part) =>
        part.instanceId === 'U1'
          ? { ...part, controlValues: { 'panel:D13.mode': 'output', 'panel:D13.level': true } }
          : part,
      ),
    };
    const simulation = new Simulation(project, lookup);
    expect(await simulation.advanceAsync(0.01)).toBe(true);

    const board = simulation.snapshot().parts.U1?.board;
    expect(board?.mode).toBe('panel');
    expect(board?.panel?.D13).toMatchObject({ mode: 'output', level: true, read: true });
    expect(simulation.snapshot().parts.LED1?.currents.A).toBeGreaterThan(10e-3);

    simulation.setControl('U1', 'panel:D13.level', false);
    expect(await simulation.advanceAsync(0.02)).toBe(true);
    expect(simulation.snapshot().parts.LED1?.currents.A).toBeLessThan(1e-6);
  });

  it('makes a PWM output with the duty it is given, and reads an analog input', async () => {
    let project = unoWithLed();
    project = place(project, 'potentiometer', 200);
    project = wire(project, 'RV1.1', 'U1.GND3');
    project = wire(project, 'RV1.3', 'U1.5V');
    project = wire(project, 'RV1.2', 'U1.A0');
    project = {
      ...project,
      parts: project.parts.map((part) =>
        part.instanceId === 'U1'
          ? {
              ...part,
              controlValues: {
                'panel:D13.mode': 'pwm',
                'panel:D13.duty': 0.25,
                'panel:D13.frequency': 500,
              },
            }
          : part,
      ),
    };
    const simulation = new Simulation(project, lookup);
    const values = await sample(simulation, 0.02, 0.0001, () =>
      Number((simulation.snapshot().parts.LED1?.currents.A ?? 0) > 5e-3),
    );

    const duty = values.reduce((sum, value) => sum + value, 0) / values.length;
    expect(duty).toBeGreaterThan(0.22);
    expect(duty).toBeLessThan(0.28);
    const a0 = simulation.snapshot().parts.U1?.board?.panel?.A0;
    expect(a0?.voltage).toBeGreaterThan(2);
    expect(a0?.adc).toBe(Math.round(((a0?.voltage ?? 0) / 5) * 1023));
  });

  it('flags the ESP32 wiring mistakes the strapping pins are known for', async () => {
    let project = place(createProject('p'), 'esp32-devkit-v1', 0);
    // A pull-up on GPIO12 makes the flash 1.8 V at reset: the chip does not boot.
    project = place(project, 'resistor', 100, { resistance: 10_000 });
    project = wire(project, 'U1.3V3', 'R1.1');
    project = wire(project, 'R1.2', 'U1.D12');
    const simulation = new Simulation(project, lookup);
    expect(await simulation.advanceAsync(0.005)).toBe(true);

    const rules = simulation.snapshot().issues.map((issue) => issue.ruleId);
    expect(rules).toContain('ESP32-STRAP-GPIO12');
    // GPIO15 floats, but the chip's own pull-up holds it high at reset: no complaint.
    expect(rules).not.toContain('ESP32-STRAP-GPIO15');
    expect(rules).not.toContain('ESP32-STRAP-GPIO2');
  });

  it('checks the wiring of a board the same whatever its pin panel says', () => {
    let project = place(createProject('p'), 'esp32-devkit-v1', 0);
    project = place(project, 'resistor', 100, { resistance: 10_000 });
    project = wire(project, 'U1.3V3', 'R1.1');
    project = wire(project, 'R1.2', 'U1.D12');
    const before = checkProject(project, lookup).map((issue) => issue.ruleId);
    project = setPanelPin(project, 'U1', 'D4', 'mode', 'output', lookup);
    project = setPanelPin(project, 'U1', 'D4', 'level', 1, lookup);

    expect(before).toContain('MCU-PIN-CAPABILITY');
    // Unused pins of the board, input-only ones included, are not floating inputs.
    expect(before).not.toContain('PIN-INPUT-FLOATING');
    expect(checkProject(project, lookup).map((issue) => issue.ruleId)).toEqual(before);
  });

  it('refuses to make an input-only ESP32 pin an output', async () => {
    const project = place(createProject('p'), 'esp32-devkit-v1', 0);
    const simulation = new Simulation(project, lookup);
    expect(await simulation.advanceAsync(0.001)).toBe(true);
    simulation.setControl('U1', 'panel:D34.mode', 'output');
    expect(await simulation.advanceAsync(0.002)).toBe(true);

    const snapshot = simulation.snapshot();
    expect(snapshot.issues.find((issue) => issue.ruleId === 'MCU-PIN-CAPABILITY')?.title).toBe(
      'D34 of U1 cannot be an output',
    );
    expect(snapshot.parts.U1?.board?.panel?.D34?.mode).toBe('input');
  });

  it('says that the ESP32 firmware is not emulated', () => {
    const project = withFirmware(place(createProject('p'), 'esp32-devkit-v1', 0), {
      files: [],
      program: { name: 'blink.hex', hex: hex('blink') },
    });
    const simulation = new Simulation(project, lookup);
    expect(simulation.snapshot().issues.map((issue) => issue.ruleId)).toContain('MCU-NOT-EMULATED');
  });
});
