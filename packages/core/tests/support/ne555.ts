import {
  DigitalDriver,
  Resistor,
  Switch,
  ThresholdSensor,
  type Circuit,
  type NodeName,
} from '../../src/index.ts';

export interface Ne555Pins {
  readonly gnd: NodeName;
  readonly trigger: NodeName;
  readonly output: NodeName;
  readonly control: NodeName;
  readonly threshold: NodeName;
  readonly discharge: NodeName;
  readonly vcc: NodeName;
}

/**
 * A 555 timer assembled from the engine's primitives, for the astable golden test.
 *
 * Analog side, all solved by the engine: the 5k / 5k / 5k divider that sets the 1/3 and
 * 2/3 thresholds, two threshold sensors standing in for the comparators, a push-pull
 * output driver and the discharge switch.
 * Digital side: the set-reset latch between them, a few lines of code here. The real
 * NE555 part arrives with the digital kernel in milestone M8.
 */
export function addNe555(circuit: Circuit, id: string, pins: Ne555Pins): void {
  const third = `${id}.third`;
  circuit.add(new Resistor(`${id}.R1`, [pins.vcc, pins.control], { r: 5000 }));
  circuit.add(new Resistor(`${id}.R2`, [pins.control, third], { r: 5000 }));
  circuit.add(new Resistor(`${id}.R3`, [third, pins.gnd], { r: 5000 }));

  const output = circuit.add(
    new DigitalDriver(`${id}.OUT`, [pins.output, pins.vcc, pins.gnd], { level: 'low' }),
  );
  const discharge = circuit.add(
    new Switch(`${id}.DIS`, [pins.discharge, pins.gnd], { ron: 10, closed: true }),
  );

  let latched = false;
  const update = (): void => {
    // Trigger (set) wins over threshold (reset), as in the real part.
    if (trigger.level) {
      latched = true;
    } else if (threshold.level) {
      latched = false;
    }
    output.setLevel(latched ? 'high' : 'low');
    discharge.setClosed(!latched);
  };
  // High while the trigger pin is below one third of the supply.
  const trigger: ThresholdSensor = circuit.add(
    new ThresholdSensor(`${id}.TRIG`, [third, pins.trigger], { rising: 0, onChange: update }),
  );
  // High while the threshold pin is above two thirds of the supply.
  const threshold: ThresholdSensor = circuit.add(
    new ThresholdSensor(`${id}.THR`, [pins.threshold, pins.control], {
      rising: 0,
      onChange: update,
    }),
  );
}
