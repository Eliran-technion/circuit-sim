import type { CircuitElement } from '../analog/element.ts';
import { Capacitor, Inductor, Resistor, Switch } from '../analog/elements/passive.ts';
import { Bjt, Diode, Mosfet } from '../analog/elements/semiconductors.ts';
import { CurrentSource, RegulatedSource, VoltageSource } from '../analog/elements/sources.ts';
import type { ErcElement } from './types.ts';

/**
 * What a primitive of the engine is to the wiring check: a resistor is a path for direct
 * current with so many ohms, a diode conducts from its first node to its second, and so
 * on. This is the only place that knows both the engine's elements and the check.
 */
export function describeElement(element: CircuitElement): ErcElement {
  const nodes = element.terminals;
  if (element instanceof Resistor) {
    return { role: 'resistor', nodes, resistance: element.resistance };
  }
  if (element instanceof Switch) {
    return { role: 'switch', nodes, resistance: element.resistance };
  }
  if (element instanceof Inductor) {
    return { role: 'inductor', nodes, resistance: 0, inductance: element.inductance };
  }
  if (element instanceof Capacitor) return { role: 'capacitor', nodes };
  if (element instanceof VoltageSource) {
    const { waveform } = element;
    // Only a steady source makes a supply rail whose voltage is known beforehand.
    return waveform.type === 'dc'
      ? { role: 'source', nodes, voltage: waveform.value }
      : { role: 'source', nodes };
  }
  if (element instanceof RegulatedSource) {
    // Switched off it is a pair of open terminals.
    return element.isOn
      ? {
          role: 'source',
          nodes,
          voltage: element.voltageSetting,
          currentLimit: element.currentLimit,
        }
      : { role: 'other', nodes };
  }
  if (element instanceof CurrentSource) return { role: 'source', nodes };
  if (element instanceof Diode) return { role: 'diode', nodes };
  if (element instanceof Bjt || element instanceof Mosfet) return { role: 'transistor', nodes };
  return { role: 'other', nodes };
}
