/**
 * The example gallery (SPEC 16, milestone M10): ready projects that open with one click.
 * Each is an ordinary project file in the repository's `examples/` folder; the ones with a
 * board carry their sketch and the program built from it, so they run without the build
 * service. The files are loaded only when an example is opened.
 */

export interface Example {
  /** The file name in `examples/`, without `.circuit.json`. */
  readonly slug: string;
  readonly title: string;
  /** What the circuit is, in a sentence or two. */
  readonly summary: string;
  /** What to do once it is open. */
  readonly tryThis: string;
  /** Short labels: the board, the instruments, the kind of circuit. */
  readonly tags: readonly string[];
}

export const EXAMPLES: readonly Example[] = [
  {
    slug: 'blink',
    title: 'Blink an LED',
    summary:
      'The first Arduino program: the LED on pin 13, with a 220 Ω resistor, turns on and off every half second.',
    tryThis:
      'Press Run and watch the LED. Click the resistor to read its current, about 13 mA, in the Inspector.',
    tags: ['Arduino Uno', 'Breadboard'],
  },
  {
    slug: 'button-led',
    title: 'Button toggles an LED',
    summary:
      'A push button on pin 2, read with the internal pull-up and debounced in software, turns the LED on and off.',
    tryThis: 'Press Run, then click the button. The Serial Monitor counts the presses.',
    tags: ['Arduino Uno', 'Breadboard'],
  },
  {
    slug: 'potentiometer-adc',
    title: 'Potentiometer, analogRead and PWM',
    summary:
      'A potentiometer divides 5 V into A0. The program prints the reading and the voltage, and dims an LED with PWM.',
    tryThis:
      'Press Run, open the Serial Monitor and turn the knob (drag it, or use its control in the Inspector).',
    tags: ['Arduino Uno', 'Breadboard', 'Analog input'],
  },
  {
    slug: 'rc-low-pass',
    title: 'RC low-pass filter on the oscilloscope',
    summary:
      'A signal generator drives a 1 kΩ and 1 µF filter at its cutoff, 159 Hz, where the output is 71 % of the input and an eighth of a period late.',
    tryThis:
      'Press Run and look at the Scope tab and the multimeter. Change the generator frequency and watch the output grow or shrink.',
    tags: ['Instruments', 'No code'],
  },
  {
    slug: 'transistor-motor',
    title: 'Transistor motor switch and LED dimmer',
    summary:
      'A 9 V battery on a breadboard: a potentiometer dims an LED, and a button switches a DC motor through a 2N2222 with a flyback diode.',
    tryThis: 'Press Run, turn the knob, then hold the button and watch the motor spin.',
    tags: ['Breadboard', 'No code'],
  },
  {
    slug: 'ne555-astable',
    title: '555 timer blinking an LED',
    summary:
      'An NE555 in astable mode with 1 kΩ, 10 kΩ and 47 µF blinks an LED about 1.5 times a second, with no program at all.',
    tryThis:
      'Press Run. In the Scope tab, set the time base to 200 ms per division to see the capacitor charge and the output switch.',
    tags: ['Breadboard', 'Instruments', 'No code'],
  },
  {
    slug: 'night-light',
    title: 'Night light with an op-amp comparator',
    summary:
      'A light-dependent resistor and an LM358 comparator switch an LED on in the dark. Feedback from the output gives the switch hysteresis, so it does not flicker at dusk.',
    tryThis:
      'Press Run, select the photoresistor and lower its light level. The LED comes on near 10 lx and stays on until the light rises above about 25 lx.',
    tags: ['Breadboard', 'Analog', 'No code'],
  },
  {
    slug: 'shift-register',
    title: '74HC595 shift register LED bar',
    summary:
      'Three Arduino pins drive eight LEDs through a 74HC595 shift register. A single lit LED runs back and forth.',
    tryThis:
      'Press Run. In the Code tab, change the pattern given to show() to light several LEDs.',
    tags: ['Arduino Uno', 'Breadboard', 'Digital IC'],
  },
  {
    slug: 'weather-lcd',
    title: 'Temperature and humidity on an LCD',
    summary:
      'A DHT22 sensor read without a library, and a 16×2 LCD driven through its I2C backpack with plain Wire calls.',
    tryThis:
      'Press Run. Click the sensor and move its temperature and humidity controls; the LCD follows within a second.',
    tags: ['Arduino Uno', 'I2C', 'Sensor'],
  },
  {
    slug: 'servo-sweep',
    title: 'Servo sweep',
    summary: 'The Servo library sweeps an SG90 micro servo from 0 to 180 degrees and back.',
    tryThis: 'Press Run and watch the horn turn. Switch to 3D to see it from the side.',
    tags: ['Arduino Uno', 'Actuator'],
  },
  {
    slug: 'ultrasonic-distance',
    title: 'Ultrasonic distance sensor',
    summary:
      'An HC-SR04 measures distance from the time its echo takes; the program prints it in centimetres.',
    tryThis:
      'Press Run, open the Serial Monitor, then click the sensor and change its distance control.',
    tags: ['Arduino Uno', 'Sensor'],
  },
  {
    slug: 'oled-bar-graph',
    title: 'OLED bar graph',
    summary:
      'An SSD1306 OLED display on I2C shows the potentiometer reading as a bar, drawn byte by byte with no display library.',
    tryThis: 'Press Run and turn the knob: the bar follows it.',
    tags: ['Arduino Uno', 'I2C', 'Display'],
  },
  {
    slug: 'whats-wrong',
    title: "What's wrong with this circuit?",
    summary:
      'A 9 V circuit with three classic mistakes. The wiring check finds two before it runs; running it shows the third.',
    tryThis:
      'Open the Problems tab and read what the wiring check says. Press Run to see what happens, then fix the circuit.',
    tags: ['Breadboard', 'Mistakes', 'No code'],
  },
];

const files = import.meta.glob<string>('../../../../examples/*.circuit.json', {
  query: '?raw',
  import: 'default',
});

/** The text of an example's project file. */
export async function exampleText(slug: string): Promise<string> {
  const load = files[`../../../../examples/${slug}.circuit.json`];
  if (load === undefined) throw new Error(`There is no example called ${slug}.`);
  return load();
}
