/**
 * Demo for milestone M1. Solves two small circuits with the engine and prints the
 * results next to the textbook answers.
 *
 *   npm run demo:core
 */
import process from 'node:process';
import {
  Capacitor,
  Circuit,
  Diode,
  GROUND,
  MnaSolver,
  Resistor,
  VoltageSource,
} from '../src/index.ts';

function print(line = ''): void {
  process.stdout.write(`${line}\n`);
}

function column(text: string, width: number): string {
  return text.padStart(width);
}

// ----- 1. An LED and its series resistor: a DC operating point ---------------------------

{
  const circuit = new Circuit();
  const supply = circuit.add(new VoltageSource('V1', ['vcc', GROUND], { v: 5 }));
  const resistor = circuit.add(new Resistor('R1', ['vcc', 'anode'], { r: 150 }));
  // The red LED of the specification's own example (section 8.6).
  const led = circuit.add(new Diode('LED1', ['anode', GROUND], { is: 1e-18, n: 1.9, rs: 5 }));
  const solver = new MnaSolver(circuit);
  solver.solveDc();

  print('1. A red LED on 5 V through 150 ohm (DC operating point)');
  print(`   LED voltage      ${solver.voltage('anode').toFixed(3)} V`);
  print(`   LED current      ${(led.current(0) * 1e3).toFixed(2)} mA`);
  print(`   Resistor power   ${(resistor.power() * 1e3).toFixed(1)} mW`);
  print(`   LED power        ${(led.power() * 1e3).toFixed(1)} mW`);
  print(`   Supply delivers  ${(-supply.power() * 1e3).toFixed(1)} mW`);
  print();
}

// ----- 2. Charging a capacitor: a transient ----------------------------------------------

{
  const [volts, ohms, farads] = [5, 1000, 1e-6];
  const tau = ohms * farads;
  const circuit = new Circuit();
  circuit.add(new VoltageSource('V1', ['in', GROUND], { v: volts }));
  circuit.add(new Resistor('R1', ['in', 'out'], { r: ohms }));
  circuit.add(new Capacitor('C1', ['out', GROUND], { c: farads }));
  const solver = new MnaSolver(circuit);

  print('2. Charging 1 uF through 1 kohm from 5 V (time constant 1 ms)');
  print(
    `   ${column('time', 8)} ${column('simulated', 12)} ${column('formula', 12)} ${column('error', 10)}`,
  );
  for (const multiple of [0.1, 0.5, 1, 2, 3, 5]) {
    solver.advanceTo(multiple * tau);
    const simulated = solver.voltage('out');
    const exact = volts * (1 - Math.exp(-multiple));
    const error = (100 * Math.abs(simulated - exact)) / exact;
    print(
      `   ${column(`${(multiple * tau * 1e3).toFixed(1)} ms`, 8)} ${column(`${simulated.toFixed(4)} V`, 12)} ${column(`${exact.toFixed(4)} V`, 12)} ${column(`${error.toFixed(3)} %`, 10)}`,
    );
  }
  print(`   (${solver.stats.steps} time steps, chosen automatically)`);
}
