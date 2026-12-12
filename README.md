# circuit-sim

A browser-based electronics lab: place real-looking parts on a virtual breadboard, wire them,
write firmware for a microcontroller, press **Run**, and watch the circuit behave as it would on
the bench — including what goes wrong.

The full product and technical specification is in [docs/SPEC.md](docs/SPEC.md).

## Status

The first release is complete: milestones **M0 to M10** of the specification. Open
**Projects and examples** (or "Or open an example" on an empty bench) for 13 ready circuits:
blinking LEDs, a 555 timer, a night light with an op-amp comparator, a shift register, a
servo, distance and temperature sensors, an OLED and an LCD, and a circuit full of mistakes
to find. Or build your own from 50 parts in 2D or 3D:

- **Simulation in real time** of analog circuits, digital chips and Arduino firmware: the Uno
  and the Nano run real compiled programs on an emulated ATmega328P; every board can also run
  a JavaScript sketch in scripted mode.
- **Mistakes have consequences**: the wiring is checked as you draw it, and an overloaded
  part is destroyed as a real one would be, with the numbers and a way to fix it.
- **Instruments on the bench**: a power supply, a signal generator, a multimeter and a
  four-channel oscilloscope.
- **Parts of your own**: import a `.part.json`; the format is documented for authors in
  [docs/COMPONENT_FORMAT.md](docs/COMPONENT_FORMAT.md).
- **Projects** are kept in the browser (My projects) and can be saved as files.

Progress notes for each milestone are in [docs/progress/](docs/progress/); the decisions
taken along the way are in [docs/DECISIONS.md](docs/DECISIONS.md).

## Start

You need [Node.js](https://nodejs.org/) 24 or 26 (LTS).

```
npm install && npm run dev
```

Then open <http://localhost:5173>.

## Commands

| Command             | What it does                                                       |
| ------------------- | ------------------------------------------------------------------ |
| `npm run dev`       | Start the app with hot reload on port 5173.                        |
| `npm run build`     | Build the static site into `packages/app/dist`.                    |
| `npm run preview`   | Serve the built site on port 4173.                                 |
| `npm test`          | Run the unit tests of every package.                               |
| `npm run e2e`       | Run the browser smoke tests against the built site.                |
| `npm run lint`      | Lint all code.                                                     |
| `npm run format`    | Format all files with Prettier.                                    |
| `npm run typecheck` | Type-check every package.                                          |
| `npm run check`     | Everything CI runs: lint, format, typecheck, tests, build, e2e.    |
| `npm run part -- …` | Part file tool: `validate`, `test`, `preview` a `.part.json` file. |

The browser tests need a one-time browser download: `npm run e2e:install`.

## Layout

```
packages/
  core/          pure TypeScript, no DOM: netlist, solver, digital kernel, scheduler, ERC, damage
  parts/         part loader, JSON Schema, expression language, behavior sandbox, built-in library
  mcu/           board adapters and the peripheral <-> pin bridge
  app/           React UI: canvas, library, inspector, problems panel, instruments, editor
tools/
  build-service/ optional local arduino-cli wrapper: the Build button of the Code tab
  part-cli/      validate / test / preview a .part.json from the terminal
docs/            specification, decisions, third-party licenses, progress notes
e2e/             Playwright smoke tests
tests/           repository-level tests (dependency direction)
```

Dependencies point one way only: `app → mcu → parts → core`. ESLint and
`tests/architecture.test.ts` enforce it.

## Building firmware

A static web page cannot run a compiler. The Code tab offers two paths (spec section 4.3):

1. **Upload a compiled file** (`.hex`) — always available, nothing to install. In the Arduino
   IDE, _Sketch → Export Compiled Binary_ writes one next to the sketch.
2. **Local build service** — a small Node server in `tools/build-service` that runs
   `arduino-cli` for the **Build** button. Install
   [arduino-cli](https://arduino.github.io/arduino-cli/) and the AVR core once:

   ```
   arduino-cli core install arduino:avr
   ```

   then start the service in a terminal and leave it running while you work:

   ```
   npm run build-service
   ```

   It listens on `127.0.0.1:3220` and accepts requests from pages on this computer only. See
   [tools/build-service/README.md](tools/build-service/README.md) for its options.

## Documentation

- [docs/SPEC.md](docs/SPEC.md) — product and technical specification.
- [docs/DECISIONS.md](docs/DECISIONS.md) — decisions taken where the specification left a choice.
- [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md) — dependencies and their licenses.
