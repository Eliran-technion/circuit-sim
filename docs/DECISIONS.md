# Decisions

Choices made where the specification ([SPEC.md](SPEC.md)) left room, newest milestone last.
Each entry says what was decided and why, so it can be revisited later.

## M0 — scaffold

### D1. TypeScript 6.0.x, not 7

The latest TypeScript is 7.0.2, but `typescript-eslint` 8.74 (the type-aware linter) declares
support for `typescript >=4.8.4 <6.1.0`. Running the linter on an unsupported compiler would make
lint results untrustworthy, so TypeScript is pinned to `~6.0.3`. Move to 7 when
`typescript-eslint` supports it.

### D2. npm workspaces, packages consumed as source

One repository with npm workspaces (`packages/*`, `tools/*`). Each library's `package.json`
exports `./src/index.ts` directly. Vite, Vitest and Node all read the TypeScript source, so there
is no per-package build step and no build ordering to get wrong. Only the app is ever bundled.

### D3. Tools run under plain Node, no transpiler

Node 24+ runs TypeScript files directly by stripping the types. To stay compatible with that,
relative imports carry the `.ts` extension (`allowImportingTsExtensions`) and only erasable syntax
is allowed (`erasableSyntaxOnly`, `verbatimModuleSyntax`). `npm run part` is therefore just
`node tools/part-cli/src/main.ts`. A test starts the CLI as a real process to keep this working.

Consequence: Node `^24.0.0 || >=26.0.0` is required (`engines`, enforced by `.npmrc`). Node 25 is
excluded because Vitest 5 does not support it.

### D4. "Headless" is enforced by the compiler

`core`, `parts` and `mcu` each have two TypeScript configs. `tsconfig.json` compiles the source
with the ES library only — no DOM typings, no Node typings — so using `document` or `fs` there is
a compile error. `tsconfig.test.json` adds Node typings for test files only.

### D5. Dependency direction is enforced twice

`app → mcu → parts → core` (SPEC section 5) is checked by an ESLint `no-restricted-imports` rule
per package (source imports) and by `tests/architecture.test.ts` (`package.json` dependencies).
Both are needed because npm hoists every workspace package, which would otherwise let a forbidden
import resolve.

### D6. Strict type-aware linting from day one

ESLint uses `typescript-eslint`'s `strictTypeChecked` and `stylisticTypeChecked` presets.
`console` is banned in all code; tools write to `process.stdout` / `process.stderr`.

### D7. Browser tests run against the production build

Playwright starts `vite preview` on the built site (port 4173), not the dev server, so the smoke
tests exercise exactly what gets deployed. One test asserts that the page makes no request to any
other origin (SPEC 4.1: static site, works offline).

### D8. Relative asset base

Vite builds with `base: './'`. The same build works at a domain root and under
`https://<user>.github.io/<repo>/`, whatever the repository ends up being called.

### D9. The theme is stored in localStorage

SPEC 4.1 puts settings in IndexedDB. The theme is the one exception: it must be read synchronously
before first paint to avoid a flash of the wrong theme, and IndexedDB is asynchronous. A small
inline script in `index.html` sets it; a unit test keeps its storage key in sync with
`src/theme.ts`. With no stored choice the app follows the operating system, live.

### D10. Visual identity for the shell (provisional — SPEC 20.5 is an open question)

- Palette taken from the bench: instrument-chassis greys for panels, the blue-grey of an
  anti-static mat for the canvas, solder-mask green as the single accent. Red, black, amber and
  blue are kept out of the chrome because on the canvas they will mean supply, ground, warnings
  and rails.
- Typeface: IBM Plex Sans (variable), self-hosted through `@fontsource-variable/ibm-plex-sans` so
  no request leaves the app's origin. License OFL-1.1.
- Icons and the product mark are original SVGs drawn for this project.

### D11. Canvas scale

Part geometry is in millimetres. At 100 % zoom one millimetre is 4 screen pixels
(`PX_PER_MM` in `packages/app/src/view-scale.ts`), so the 2.54 mm pin grid is 10.16 px. The grid
and the scale bar on the empty canvas are both computed from these constants.

### D12. Unfinished features say so

Following "no fake physics" (SPEC 0.6), nothing in the shell shows a placeholder result. The Run
controls are disabled, each tool tab states that its feature is not in this build, and
`part-cli validate|test|preview` exits with code 2 and an explanation instead of printing a result
it did not compute.

### D13. Files created only when their milestone arrives

`docs/COMPONENT_FORMAT.md`, `packages/parts/schema/part.schema.json`, `docs/part-examples/` and
`public/parts/` are not stubbed. They appear with M2 / M7, complete, rather than sitting in the
repository as empty files that look like documentation.

### D14. Git setup

Single `main` branch with one commit per milestone for now; feature branches start with M1. There
is no remote yet — creating the GitHub repository (name, public or private) is the owner's call
and is raised at the M0 review. CI is defined in `.github/workflows/ci.yml` and will first run
when the repository is pushed.

## M1 — analog engine

### D15. Three rule ids added for solver failures (addition to SPEC 10.4)

SPEC 10.4 lists `SOLVER-NOT-CONVERGING`. SPEC 6.2 also requires a singular system to be reported
with "the offending loop/node", which needs ids of its own. Added:

- `SOLVER-VOLTAGE-LOOP` — a closed loop of elements that each fix the voltage across themselves
  (two ideal sources in parallel; at DC also inductors).
- `SOLVER-CURRENT-CUTSET` — a forced current with no return path (at DC a capacitor does not count
  as a path).
- `SOLVER-SINGULAR` — any other system with no unique solution.

Nothing existing changed, so `schemaVersion` stays at 1.0. These ids go into
`docs/COMPONENT_FORMAT.md` when it is written (M7).

### D16. A transient starts from an unpowered circuit

By default a run starts at t = 0 with capacitors and inductors at their initial conditions (zero
unless given) and the sources switching on, like plugging in a real circuit. Starting from the DC
operating point, the SPICE default, is available as `initialState: 'dc'`.

### D17. Every isolated island gets its own 0 V reference

A battery and an LED with no ground symbol is a normal circuit on a breadboard. The solver finds
the islands of the circuit and gives each one a reference: ground if the island touches it, else a
node named in `referenceNodes`, else the negative terminal of the island's first voltage source,
else its first node. Voltages are reported relative to the island's reference. This also keeps the
matrix well conditioned, which a bare gmin to a single global ground does not.

### D18. Sign conventions

A terminal current is the current flowing from the circuit **into** the element at that terminal,
which is what `I('pin')` means in SPEC 8.9. `power()` is the power dissipated, so a source that
feeds a load reports a negative current at its + terminal and a negative power. A positive current
source value flows from its + terminal, through the source, to its - terminal (SPICE convention).

### D19. Structural problems are found in the graph, not in the numbers

Loops of ideal sources and open current sources are detected by walking the circuit graph before
anything is factored, which gives exact answers and names the parts involved. The numeric LU check
is a last resort and fires only on an exactly zero or non-finite pivot, so it cannot misread a
legitimately tiny pivot (a node held only by gmin). A matrix that is singular only at one Newton
iterate counts as a failed attempt, not as a singular circuit.

### D20. Time step control

- Trapezoidal integration; backward Euler for the first step after any discontinuity (start, a
  source edge, a switch, a part removed), which restarts at `dtMin`.
- The step is chosen from the local truncation error of every capacitor voltage and inductor
  current, estimated with divided differences of the accepted history. Default tolerance
  `lteRelTol = 1e-4` (SPICE uses about 7e-3): measured on the golden circuits this gives errors of
  0.03 % to 0.08 % for about 1.6 times the steps of 1e-3.
- A step is lengthened only when the error control allows at least 1.25 times, so that a linear
  circuit keeps one step size and reuses its factorisation (SPEC 6.2).
- If a capacitor current or inductor voltage flips sign on three steps running (trapezoidal
  ringing), the next two steps use backward Euler.
- Independent sources report their edges and corners as breakpoints; a step always ends exactly on
  one. Waveforms are left-continuous at a jump, so the step ending on an edge still integrates the
  old value. A sine limits the step to a fortieth of its period.

### D21. Threshold crossings are located in time

`ThresholdSensor` watches a voltage against thresholds with hysteresis. When a step contains a
crossing the solver shortens it, by interpolation, until the crossing is within `eventTimeTol`
(default `dtMin`, 1 µs) of the step's end, then reports it. This is the analog half of the
mixed-signal bridge of SPEC 6.3; the digital kernel that uses it is M8.

### D22. The digital driver switches real rail resistances

SPEC 6.3 describes digital outputs as Thevenin drivers (`V_OH` / `V_OL`, `R_out`). `DigitalDriver`
has terminals [out, vcc, gnd] and connects `out` to `vcc` through `rHigh`, or to `gnd` through
`rLow`, or to nothing. Seen from the output pin that is a Thevenin driver, and the output current
really leaves through the supply pins, which the supply-overload rules of SPEC 10.4 will need.

### D23. Op-amp model

Ideal form (3 terminals): a linear gain with optional output resistance; its output current
returns through ground. Railed form (5 terminals): the output follows
`middle + swing * tanh(gain * vd / swing)` between the rails minus `dropHigh` / `dropLow`, and the
output current is taken from vcc when sourcing and returned to vee when sinking. Neither form has
slew rate, bandwidth, input bias current or quiescent supply current; a part that needs them adds
them in its sub-circuit.

### D24. Behavioral sources take a function

The engine's behavioral source takes a JavaScript function of its control voltages and time, and
measures the function's slopes numerically so it is solved implicitly. The expression language of
SPEC 8.9 (M2) will compile to such a function.

### D25. Semiconductor models

- All models are evaluated at 27 °C (300.15 K); there is no temperature parameter.
- Diode: `i = is (exp(v / (n Vt)) - 1) - ibv exp(-(v + bv) / (nbv Vt))`, so the reverse current is
  exactly `ibv` at the breakdown voltage `bv`. No junction capacitance.
- BJT: Ebers-Moll in transport form (`is`, `bf`, `br`, `nf`, `nr`); no Early effect, no
  capacitances.
- MOSFET: level 1 with the body tied to the source. `vto` is given in the device's own polarity
  (positive for an enhancement device of either type). A body diode is included unless
  `bodyDiode: false`. No gate capacitance, so the gate draws no current at all.
- gmin of 1e-12 S goes from every node to its reference (SPEC 6.2) and across every junction.

### D26. Parameter names of the primitives

Constructors take `(id, nodes, params)` with the names used in the specification's own examples
(`r`, `c`, `l`, `v`, `i`, `is`, `n`, `rs`, ...), so the `elements` of a `.part.json` sub-circuit
(SPEC 8.6) can be passed straight through in M2.

### D27. Netlist

Pins are keyed as `instance.pin` (split at the first dot, so instance ids must not contain one). A
net's id is its smallest pin key, which is stable while that pin stays in the net. Adding pins and
connections merges nets incrementally; removing one triggers a rebuild on the next query, which
for the size of a breadboard project is negligible.

### D28. The 555 of the golden test is assembled in the test

SPEC 6.6 asks for a 555 astable test in M1, but the 555 part and the digital kernel are M8. The
test builds the timer from engine primitives (the resistor divider, two threshold sensors as
comparators, a driver, a discharge switch) with the set-reset latch as a few lines of test code.

### D29. Dense LU for now

The linear solver is a dense LU with partial pivoting behind a `LinearSolver` interface. Measured
on the development machine with a 150-node, 300-element RC ladder driven by a square wave: 289 %
of real time when linear, 61 % with 30 diodes added (small circuits: 7 to 11 times real time). The
SPEC 6.5 target is therefore met for linear circuits and not yet for large nonlinear ones. A
sparse solver is planned for the performance pass (M10), or earlier if the interactive run loop
(M4) needs it.
