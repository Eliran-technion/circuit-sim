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

Superseded in M10 by the sparse solver (D116).

## Owner's amendments to the specification (2026-12-11)

### D30. No approval stops between milestones

SPEC 0.2 and 18 say to stop and ask for review after every milestone. The owner replaced that:
work straight through, record decisions here instead of asking, and send one message when the
final product is ready. Before that message the product is to be tested in the running app, the
way the owner will see it. Each milestone is still committed on its own and merged into `main`.

### D31. The 3D bench view is part of the first release

SPEC 2 lists the 3D bench view as P2 and SPEC 20.1 says "2D first". The owner raised it to the
same importance as the 2D view: v1 ships both. Consequences:

- The part format gains a 3D description (D32), so every built-in part has one from the start.
- The 2D drawing of a part is its **top view**; the 3D view supplies the realism. The two views
  share pin positions, so a part sits in the same holes in both.
- A part without a 3D description still appears in 3D, as a flat block carrying its 2D drawing.

## M2 — part format

### D32. Part schema 1.1: `visual.model3d`

An optional block of simple solids: `box`, `cylinder` (optionally tapered), `sphere`, `extrusion`
(an outline given height) and `tube` (a centre line with a radius: leads and wires). Coordinates
are millimetres; x and y are those of the 2D drawing and z points up from the board surface, so
pins are at z = 0 and leads go negative. Each solid has a colour, an optional material (`plastic`,
`metal`, `glass`, `ceramic`, `rubber`), opacity and rotation. `bindings` drive a solid's
`emissive`, `opacity` or `visible` from an expression, as the 2D bindings drive SVG attributes.

Nothing else changed, so files written for 1.0 load unchanged. The loader accepts both versions
and writes 1.1; a 1.0 file may not contain `model3d`.

### D33. The schema is validated by a validator of our own

`packages/parts/schema/part.schema.json` is standard JSON Schema (draft 2020-12). The loader
validates against it with a small validator written for the subset of keywords the schema uses,
because its error messages are the product here (SPEC 8.10): exact path, plain words, "did you
mean". It needs no code generation, so it also runs under a strict content security policy. A test
compiles the same schema with Ajv, the reference implementation, and checks that both validators
agree on every library part and on some thirty broken ones.

### D34. Details of the format the specification left open

- Unknown properties are errors everywhere, so a misspelled field cannot be silently ignored.
- `id`: kebab-case. `version`: three dotted numbers. Property and control ids: identifiers, since
  they appear as `prop.<id>` and `ctl.<id>`. Pin ids: anything without spaces, dots or quotes.
  Rule ids: upper-case words joined by dashes.
- `properties[].options` and `controls[].options` list the allowed values of an `enum` property
  and of a `select` control.
- `rules[].measure.limit` may be a number or an expression such as `"prop.powerRating"`.
- `model.elements[].id` is optional; without it elements are named after their type and position.
- `model.kind: "instrument"` takes an `instrument` name plus optional `elements` and `source`.
  This shape is provisional until the instruments are built (M6).
- Self-tests: the part under test may be given `props`; `{ "primitive": "ground" }` with the pin
  `gnd` ties a net to ground (without one, the negative terminal of the first source is 0 V);
  `runFor: 0` solves the DC operating point; a pin is named `REF.pin`, or just `pin` for the part
  under test; primitive parameters are plain values.
- Selectors: `#id`, `.class`, a tag name, or a combination such as `rect#body`. No combinators.
- Drawings may not contain `<style>`, links, animations, `foreignObject` or scripts; `href` and
  `url()` may only point at ids inside the drawing; raster images must be embedded.

### D35. Primitives a part model may use

`resistor` (r), `capacitor` (c, ic), `inductor` (l, ic), `vsource` (v or waveform), `isource` (i
or waveform), `diode` (is, n, rs, bv, ibv, nbv), `bjt` (type, is, bf, br, nf, nr), `mosfet` (type,
vto, kp, lambda, bodyDiode), `switch` (ron, roff, closed), `vcvs` (gain), `vccs` (gm), `cccs`
(gain), `ccvs` (r), `opamp` (gain, rout, dropHigh, dropLow; 3 or 5 nodes), `driver` (rHigh, rLow,
level) and `bsource` (mode, expr). A numeric or true/false parameter may be a string holding an
expression of `prop.*`, `ctl.*` and `state.*`; it is re-evaluated when one of those changes. The
`expr` of a `bsource` may also read node voltages with `V('node')` and the time with `t()`.

### D36. Expression language

- Values are numbers, true/false and text. In arithmetic true and false count as 1 and 0; text is
  an error. A condition accepts true/false or a number (non-zero is true).
- `state.x` that no script has written yet reads as 0, so bindings work before a script runs.
- `avg(expr, seconds)` and `rms(expr, seconds)` are means over the last `seconds` of simulation
  time. The time before the simulation started counts as zero, so a start-up spike cannot look
  like a sustained value. The duration must be a literal number.
- `rotate()`, `translate()` and `scale()` build SVG transform text for visual bindings (the
  specification's own example uses `rotate`).
- Pin names passed to `V`, `I` and the topology functions must be literal text, so a part can be
  checked for unknown pins when it is loaded.
- Each place an expression appears allows a fixed set of functions; anything else is a load-time
  error. Element parameters: `prop`, `ctl`, `state`. Visual bindings: also `V`, `I`, `P`, `t`,
  `avg`, `rms` and the transforms. Runtime rules: everything but the transforms. Static rules:
  `prop`, `ctl` and the topology functions only (SPEC 10.3).

### D37. Checks beyond the list of SPEC 8.10

A node of a model that is not a pin and is used only once is an error: it is almost always a
misspelled pin, which would otherwise silently become a dangling internal node. A part marked for
breadboards must have its pins on the 2.54 mm grid. A recommended operating range may not exceed
the absolute maximum. A pin the model never touches, and a pin drawn outside the drawing, are
warnings.

### D38. Part rules are evaluated; their effects are not applied yet

`RuleMonitor` evaluates the rules a part declares (SPEC 10.3) and raises issues with the measured
value and limit filled in. What a rule's `effect` does to the part (damage, the failed model) is
milestone M5, together with the generic static and runtime rules.

### D39. The behavior sandbox

- Scripts run in a dedicated Worker and talk to the simulation only through messages: the
  simulation sends a snapshot (time, pin voltages and levels, controls) with each callback and
  gets back a list of effects (pin writes, timers, logs, issues) and the script's state.
- One request at a time, each with a budget (200 ms per callback, 5 s to load). A script that
  overruns gets the whole Worker terminated, the only way to stop a busy thread;
  `PART-SCRIPT-TIMEOUT` names the part. A script that throws produces `PART-SCRIPT-ERROR` (a rule
  id added here) and the sandbox carries on.
- Before any script loads, the Worker loses: network access (`fetch`, `XMLHttpRequest`,
  `WebSocket`, `importScripts`, ...), other threads and channels, storage, wall-clock timers,
  `performance`, and under Node `process`, `require` and `Buffer`. `Date.now()`, `new Date()` and
  `Math.random()` throw and point to `ctx.time` and `ctx.random()`, which keeps runs repeatable.
- A script may not contain the word `import` at all, which rules out loading other code.
- `ctx` has pins, `prop`, `ctl`, `state`, `time`, `after`, `setTickPeriod`, `random`, `log` and
  `raise`. The protocol helpers, `display` and `audio` of SPEC 9 arrive with the digital kernel
  (M8), as does applying the effects to the circuit; until then they throw a clear error.
- The sandbox is a guard rail against mistakes and casual misuse, not a security boundary against
  a determined attacker. The import dialog of M7 will say when a part contains script code.

### D40. Library conventions

Drawings are top views at 10 units per millimetre, with a pad drawn at every pin. Model parameters
come from typical datasheet values or widely published SPICE models; every part states its
assumptions in `meta.notes`. `datasheetUrl` is left empty rather than guessed. A library test
requires of every part: no warnings, a 3D model whose leads pass through the pin positions, at
least one rule guarding its ratings, and self-tests showing each rule both quiet and firing.

### D41. `part validate` runs the self-tests too

SPEC 8.10 counts passing self-tests as part of validation, so `npm run part -- validate` does
everything: schema, semantic checks, loading the script in the sandbox, self-tests. `test` shows
every expectation with its measured value; `preview` prints the summary card of SPEC 15.3. All
three accept several files and folders. Exit code 0 means valid, 1 a part failed, 2 a usage error.

### D42. Tests may assert non-null with `!`

The lint rule against the non-null assertion is switched off for test files only: a test that
indexes into a fixture it has just built is checking that assumption itself.

## M3 — editor

### D43. A fifth layer, `sim`, between the engines and the UI

SPEC 5 names four packages. The project model, its editing, the netlist of a project and (from M4)
the run loop belong to none of them: they need `parts` and `core`, must run in Node and in a
Worker, and must not know React. They live in `packages/sim`. The dependency rule becomes
`app -> sim -> mcu -> parts -> core`, enforced like the others by ESLint and
`tests/architecture.test.ts`.

### D44. The project model

A project is immutable data (SPEC 5.1); every edit is a function from one project to the next,
which is what makes undo a list of projects.

- A part's `position` is where the **centre of its drawing** sits on the bench, in millimetres;
  `rotation` is 0, 90, 180 or 270 degrees clockwise seen from above, about that centre.
- Whether a part is plugged into a breadboard is not stored. It follows from positions: a part pin
  within 0.3 mm of a breadboard hole is in that hole. Moving a part therefore reconnects it, and a
  project file cannot contradict itself.
- A part put down or dragged lands with its first pin in the nearest hole within 1.6 mm, or
  otherwise on the 2.54 mm grid.
- References are assigned as on a schematic (R1, C2, LED3, BB1), the lowest free number first.
- The project file is the project as JSON with `schemaVersion` (now 1) and a table of
  migrations keyed by the version they upgrade from (SPEC 16). The browser's storage holds the
  same text, so one reader serves both.

### D45. Part schema 1.1 gains two optional fields for the 3D view

`visual.model3d.drawingZ` is the height at which the 2D drawing is shown lying flat (the top of a
breadboard). `visual.model3d.pinHeights` gives, by pin id, the height at which a wire attaches to
a pin that is not at board level (the terminals of a battery lying on the bench). Both are
optional, so every 1.1 file written before them still loads; no tool outside this repository
generates part files yet, and `docs/COMPONENT_FORMAT.md` (M7) will describe 1.1 with them.
**The owner is told in the final report**, as SPEC 0.3 requires for section 8.

The sense of a solid's `rotate` is fixed here as well: degrees about x, then y, then z, each
turning x towards y, y towards z, z towards x. About z that is clockwise seen from above, the same
sense as a part's rotation on the bench.

### D46. A breadboard is a part like any other

`model.kind: "breadboard"`: every hole is a pin, every strip and rail an entry of
`internalConnections`. It has no rules and no self-tests, because it has no electrical behaviour
beyond those connections; the library test checks instead that every hole belongs to exactly one
strip and lies on the 2.54 mm grid. The three boards and the 9 V battery are generated by a script
and checked in as ordinary part files.

### D47. One editor, two views

All editing lives in one store (`packages/app/src/state/editor-store.ts`) that speaks bench
coordinates only. The 2D view (SVG) and the 3D view (three.js) each turn the pointer into a bench
position and draw what the store holds; neither contains editing logic, so the two cannot drift
apart.

What is under the pointer is decided in a fixed order: a bend of a wire, a pin of an ordinary
part, a wire, the body of an ordinary part, a breadboard hole, the breadboard. Pins, bends, wires
and holes are found by distance, identically in both views. Only "is the pointer on the body of a
part" is asked of the view, which knows the part's real outline: its drawing in 2D, its solids in
3D. In 2D a hole that still peeks out from under a part (the rim of an LED reaches over its
neighbours) counts as the hole.

### D48. Gestures

- Click a part in the library, click the bench to put it down. Shift keeps the part in hand; R
  turns it; Escape drops it.
- Click a pin, click a pin: a wire. Clicks on the bench in between add bends on the grid;
  Backspace removes the last. A wire can also be pulled out of a breadboard hole by dragging and
  is plugged in where it is let go.
- A hole holds one wire: clicking the end of a wire selects the wire. A pin of an ordinary part
  takes any number.
- Dragging moves parts, by their pins too (the pins cover most of a small part). A breadboard is
  the exception: it moves only once it has been selected, and then with everything plugged into
  it. Before that, a drag from its surface draws a selection box, because the parts on a board are
  what one usually wants. A newly placed breadboard is therefore not left selected.
- A selection box takes every part it touches, but a breadboard only when it is inside whole.
- Rotating a breadboard turns everything on it about the board's centre.
- 3D has no selection box: a drag on the empty bench, or on a breadboard that is not selected,
  turns the camera. Right-drag slides it, the wheel zooms, Alt+drag turns it from anywhere.
- Undo is unbounded within the session (SPEC 12); a whole drag is one step.

### D49. Wire colour follows the role of the net

SPEC 12 asks for "auto colour by net role". A new wire is black if either end is already on a net
with a ground pin, red if on a net with a supply pin, otherwise the next of eight colours. The net
counts, not just the two pins, so a jumper from a rail the battery feeds is red too.

### D50. The 3D view

- three.js (MIT), loaded only when the 3D view is first opened, so the 2D editor does not pay for
  it. Without WebGL 2 the view says so and the 2D view remains complete.
- Scene frame: x right, y up, z towards the viewer; a bench position (x, y) at height h is
  (x, h, y). Parts are built from their `model3d` solids; a part without one is a flat block
  carrying its drawing (D31). Parts plugged into a breadboard stand on its top surface.
- Wires follow their 2D route exactly as seen from above and arch over it, leaving each end
  vertically like a jumper pushed into a hole.
- Picking never depends on a frame having been drawn: a browser draws none for a background tab,
  and a click must still land on what is there.
- No physics is shown here that the 2D view does not have; both read the same project.

### D51. Storage

The open project is written to IndexedDB 0.4 s after each change and when the page is hidden, and
the project open last comes back at start-up (SPEC 16). "New project" asks first when the bench is
not empty, offering to save a file, because there is no list of stored projects yet; that list
comes with the example gallery (M10). If the browser refuses storage the status bar says so and
points to "Save as file".

### D52. Drawings are rebuilt from the checked tree

A part's drawing is put on the page from the tree the loader parsed and checked (SPEC 8.5), never
from the text of the part file, with every id and reference prefixed by the instance reference
("element ids are scoped per instance at render time"). The parser now keeps text, so labels such
as the row numbers of a breadboard are drawn.

### D53. A read-only window for tests

`window.circuitSim` reports where pins and parts are on screen and what the project and the
editor hold. The browser tests use it to find things and then act with the mouse and keyboard
only. It can change nothing but the zoom.

## M4 — running the circuit

### D54. The simulation session and its run loop live in `sim`

`Simulation` turns a project into a circuit: every part's model attached to the solver on the
nets of the project, its rules watched, its bindings evaluated. `SimulationServer` is the run loop
around it, written against a small host interface (a clock, a way to post a message, a way to run
something soon), so the same loop runs in the Worker of the app, on the page's own thread where
there are no module Workers, and in the tests on a clock the test controls.

The page sends the whole project whenever it changes, and the commands run, pause, step, reset.
The loop decides what the change means: the same parts on the same nets with other values are
applied to the running circuit (a knob turned, a resistance edited); anything else is another
circuit, powered up afresh at t = 0. A drag is sent when it ends, not while it is under way.

### D55. Time advances in quanta of 1 ms

Simulation time moves in whole steps of 1 ms, and commands take effect between them. The
results therefore depend on the number of steps taken, not on how the wall clock cut them up:
the same project and the same inputs give the same numbers (SPEC 6.4), which a test checks. SPEC
6.4 names 100 µs as the quantum for co-simulation with a microcontroller; that arrives with the
boards (M9). When the machine cannot keep up, time it owes beyond 50 ms is written off: the
simulation runs slower than real time and says so ("Simulation speed: 37 %").

### D56. Wire currents come from Kirchhoff's law, not from wire resistance

Wires are ideal, so the solver knows the current entering a net at each part pin but not how it
divides among the net's wires. It is worked out afterwards from the graph of the net: junctions
(a breadboard strip, a pin in a hole) joined by wires of equal conductance. For wires in a tree
that is exactly Kirchhoff's current law; for parallel jumpers it is the equal split of equal
wires. Giving every wire a few milliohms in the solver would have produced the same numbers at
the cost of a node per wire and a badly conditioned matrix.

### D57. What a stopped circuit shows

Nothing is computed on the page (SPEC 5). While the circuit runs or is paused the drawings show
the values of the latest snapshot. While it is stopped they show the part unpowered: every
voltage, current and power zero, controls where the user left them. That is what "off" means, not
an estimate; an LED is dark, a knob keeps its angle.

### D58. Operating a part

A control with `attachTo` is operated through the element of the drawing it names; in 3D through
the solid with the same id (a convention, not a new field: the knob of the potentiometer is
`#knob` in the drawing and the solid `knob` in the model). A press that lands on such a handle
goes to the control and never to the editor: the part is not dragged by its knob. Momentary
controls are held as long as the pointer is, toggles flip on release, knobs and sliders follow
the pointer (right or up is more, 160 px for the whole range). The same controls are in the
inspector. Operating a part is not an edit, so undo does not go back over it.

### D59. Part schema 1.1: 3D bindings can turn and shift a solid

`visual.model3d.bindings[].property` gains `angle` (degrees; about the solid's own axis for a
cylinder, else z, or about `axis` through `about`) and `dx`, `dy`, `dz` (millimetres), next
to `emissive`, `opacity` and `visible`. With them the 3D view shows what the 2D bindings show:
a knob turning, a button going down, a propeller spinning. Also, `V()` in a part's expressions
may read a named node inside the part's model (one that joins at least two elements), which is
how the motor's drawing knows the angle its rotor has turned through. Both are additions; every
existing file loads unchanged. **Told to the owner in the final report**, with D45.

### D60. The DC motor is solved, not animated

The motor's mechanical side is an equivalent circuit inside its model: speed is a voltage, torque
a current, inertia a capacitor, friction a resistor, and a second integrator holds the angle. The
solver that finds the winding current therefore also finds the speed, the spin-up time and the
back-EMF, and the propeller turns through the angle the model computed (SPEC 0.6).

### D61. Rule ids added

`PART-MODEL-ERROR`: a part whose values make no model (a resistance below its minimum in a
hand-edited file) is reported and left out, and the rest of the circuit runs. Like the solver
rules of D15 it is an addition to the list of SPEC 10.4.

### D62. Newton iteration: a solution that only rounding keeps moving is accepted

Found while testing the M4 circuit in the app: letting go of the button while the motor still
drew its starting current stopped the simulation with SOLVER-NOT-CONVERGING. The base of the
transistor was then held by picoamperes, in equations that also carry 0.4 A, and rounding moved
its voltage by microvolts on every pass without end. Past half of the allowed iterations, four
passes in a row in which no unknown moves by more than 50 times the tolerance (50 µV or 50 ppm)
now count as converged. A regression test releases the button at each of the first 25 ms.

### D63. Probes are a tool of the session

"Click any net for a quick voltage reading" (SPEC 13) conflicts with "click a pin to start a
wire". The Probe tool decides it: while it is on, a click on a pin or a wire pins a reading there
(voltage for a pin's net, current for a wire) or removes it; Escape puts the tool away. Probes
are not part of the project file, whose shape SPEC 5.1 fixes.

### D64. Open switch contacts are 1 TΩ

The push button and the slide switch were 1 GΩ when open. Through the gain of a transistor that
leaked microamperes into a load, enough to see a motor creep. 1 TΩ is nearer a real open contact.

## Milestone M5

### D65. The rule engine works on a description of the circuit, in `core`

SPEC 10 puts the rule engine in `core`, which knows nothing of part files or projects. The rules
therefore work on a plain description (`ErcCircuit`): every part with its pins (type, net,
ratings, logic levels, functions, polarity), its tags, and the primitives its model is made of at
this moment, each with a role (resistor with its ohms, source with its volts, diode, inductor,
capacitor, switch as it now stands, transistor). `sim` writes that description from a project
(`describeCircuit`); `core` describes its own elements (`describeElement`). The list of pin types
and the formatting of quantities moved from `parts` to `core` so that the rules can use them;
`parts` exports them as before, and the part format is unchanged.

### D66. What the wiring check knows about voltages without simulating

"Known supply voltage" (SPEC 10.2) is found without solving anything: a supply is a part with a
`power_out` pin and a steady source inside; its voltage is read by walking the part's own sources
and resistances from its ground pin. From any net, the check then walks outward through whatever
conducts direct current (resistances up to 10 MΩ, closed switches, inductors) and stops at the
first rails it meets. That is enough to say "this pin leads to 9 V and that one to 0 V" for the
rules about polarity, missing series resistance, pull-ups and floating inputs. A switch counts as
it stands when the check runs: an open button hides what it would connect, and pressing it is an
edit that is checked again.

### D67. Thresholds and tags the static rules use

- `LED-NO-SERIES-RESISTANCE`: a diode-like part with less than 10 Ω in series between a supply
  and its return, counting the supply's own internal resistance.
- `INDUCTIVE-NO-FLYBACK` and `LOAD-ON-GPIO`: a part is an inductive or heavy load when its model
  holds at least 1 mH, or it carries one of the tags `motor`, `relay`, `solenoid`, `servo`,
  `pump`, `heater`, `inductive`. A flyback path is a diode across the load, pointing against
  the supply.
- A part is an LED for the rules when it is tagged `led`.

Tags are part of the part file already (SPEC 8.1, `meta.tags`); the format is unchanged. The tags
the rules read will be listed in `docs/COMPONENT_FORMAT.md` (M7).

### D68. `PART-REVERSED` is not raised for plain diodes

A rectifier, signal or zener diode is very often meant to sit "backwards": a flyback diode across
a motor, a clamp, a zener regulator. The rule is raised for the supply pins of an integrated
circuit, for a polarised capacitor and for an LED (a warning: it simply stays dark), and not for
other diodes. A reversed diode that matters shows up when the circuit runs.

### D69. Generic runtime rules judge a sustained reading

SPEC 10.4 asks for sustain windows so that switching spikes do not spam. The generic rules read
every voltage, current and power through a first-order average with a time constant of 20 ms; an
input counts as undefined (`LOGIC-UNDEFINED-LEVEL`) once it has sat in the forbidden band for
50 ms. A pin is measured against the ground pin of its own part. A generic rule stands back when
the part declares a rule of its own for the same thing (same rule id, or a rule that measures
watts for `PART-OVERPOWER`), so the user is told once.

### D70. Damage (SPEC 11)

- A part is **stressed** while a rule about it holds, and **destroyed** once a rule that names a
  failure mode (`effect.damage`) has held for its `afterSeconds`. The spec's wording ("over
  operating range but under absolute max" / "absolute max exceeded") assumes two limits per
  rating; the part files have one rule per rating with a time, so the time is what separates the
  two states.
- `becomes: "open"` removes the part's model; `"short"` joins every pin to the first through
  1 mΩ; `{ "elements": [...] }` replaces the model. The change is made in the running circuit.
- The state is part of the run, reported in every snapshot, and not written to the project file
  (the file's `damageState` stays `ok`): a saved project is always whole, and **Reset** restores
  every part, as the spec says.
- With _Realistic damage_ off, nothing is destroyed; the rules still report.
- A destroyed part is recorded under Problems by one entry, rule id `PART-DESTROYED`, which
  carries the cause (the rule's title, its explanation with the measured value, its suggestion)
  and says what the part has become. This id is an addition to the lists of SPEC 10.
  **To tell the owner in the final report.**

### D71. One Problems list, from two places

The wiring check runs in the simulation's Worker for every project it is sent, running or not,
and comes back with each frame (`Frame.wiring`); the app now connects to the Worker when it
starts, not on the first Run. Runtime problems come with the snapshot, which also says which of
them hold right now (`Snapshot.active`). The panel lists each problem once, errors first, as
"In the wiring", "Happening now" or "Earlier in this run". Problems that are over stay on the list
until Reset but are not marked on the bench.

The question before a run (SPEC 10.5) is decided by checking the bench at the moment Run is
pressed, on the page's own thread, so that it can never be about an older state of the wiring.
It is asked when starting from stopped, not on Resume.

### D72. Marks on the bench are laid over the view

"Badges on the canvas" (SPEC 10.2) are drawn as an overlay above the view, placed through the
view's own bench-to-screen function, rather than into the 2D drawing. The 2D and the 3D view
therefore show the same marks with the same behaviour (hover for the titles, click to open the
problem), which D31 asks for. A problem about parts is marked on each of them; one about no part
(a dangling wire) is marked by a ring at its pin.

### D73. What a failure mode's `visual` does

`damage.<mode>.visual` names an element of the drawing and a class (SPEC 11). The app puts the
class on that element while the part is destroyed. The class `burned`, which every part of the
library uses, is styled by the app: the element and what is inside it turn black. Other class
names are applied but have no built-in look. In 3D the selector is not used: everything of the
part that is not metal turns to soot and stops glowing, and the leads stay. A part that has just
failed smokes for six seconds of simulation time, in both views.

### D74. Found while testing with the real library: a capacitor behind its series resistance

The first version of the rules recognised a capacitor by an element directly between its two
pins. The library's electrolytic capacitor has its series resistance in the model, so the
capacitor element sits behind an internal node, and `PART-REVERSED`, `CAP-REVERSE` and
`CAP-OVERVOLTAGE` did not see it. A two-lead part that holds a capacitor (or, for an LED, a
diode) is now recognised whatever else is in series inside it; the test circuits of `core` model
the series resistance too.

## Milestone M6

### D75. What an instrument is

SPEC 13 says "all instruments are parts (`model.kind: "instrument"`), wired like anything
else", and leaves the shape of that model open; D34 called the shape provisional. It is now:

```jsonc
{ "kind": "instrument", "instrument": "multimeter",
  "elements": [ … ],                       // what it is electrically: primitives, as a sub-circuit
  "readouts": { "vdc": "avg(V('V','COM'), 0.2)" },   // what it measures, by name
  "traces":   { "CH1": "V('CH1','GND')" } }          // what it records against time, by name
```

- `elements` make the instrument load the circuit as a real one does: the multimeter's
  10 MΩ and its shunt, the oscilloscope's 1 MΩ, the generator's 50 Ω.
- `readouts` are expressions the simulation evaluates and reports with every frame;
  `traces` are expressions it samples at every step it takes. Both are computed where the
  solver is, so an instrument never shows a number the solver did not produce (SPEC 0.6).
- `instrument` names the panel the app shows for it: `power-supply`, `signal-generator`,
  `multimeter`, `oscilloscope`. A custom part that gives the same readouts or traces under
  one of these names gets the same panel.
- Knobs and switches are ordinary `controls` (SPEC 8.3).

### D76. Part format 1.2 **(to tell the owner in the final report)**

`schemaVersion` is now `"1.2"`. Files written as 1.0 or 1.1 load unchanged. 1.2 adds:

1. `model.readouts` and `model.traces` of an instrument (D75).
2. The primitive `supply` (`v`, `ilimit`, optional `rout` and `on`): a regulated source
   with a current limit (D77). SPEC 6.2 has no primitive that limits its own current.
3. Expressions for the numbers inside a source's `waveform`, e.g.
   `{ "type": "sine", "amplitude": "ctl.amplitude", "frequency": "ctl.frequency" }`.
   SPEC 8.6 already says "any numeric param may be an expression"; until now a waveform was
   taken as a constant.

A file that uses one of these and says 1.0 or 1.1 is told which `schemaVersion` it needs.
The 25 files of the built-in library are all written as 1.2.

### D77. The bench supply is one primitive with three straight lines

A constant-voltage, constant-current supply is a piecewise-linear source: 10 mΩ behind the set
voltage while the load takes less than the limit, a current source at the limit beyond, and
nothing at all when a higher voltage is forced on it (it does not sink current) or when it is
switched off. Newton's method takes the three stretches one at a time, since the middle one is
only millivolts wide and an iterate can leap over it for ever. The change from one to the other
is an event the solver lands a step on, so that a capacitor charged at the current limit stops
at the set voltage and not a step beyond it.

The wiring check knows a bench supply as a rail at its set voltage with a current limit. An
LED straight across it is an error when the limit is above 30 mA and no complaint when it is at
or below: turning the limit down to 20 mA is the proper way to light an LED from a bench supply.

### D78. The signal generator

Three sources in series (sine, square, triangle), each with its amplitude switched to zero
unless its shape is chosen, a DC source for the offset, and 50 Ω in series that is also the
output switch. PWM is the square source between the offset and the offset plus the amplitude.
A waveform of zero amplitude asks the solver for no breakpoints and no small steps. Amplitude
means peak. A change of frequency takes effect at once and does not keep the phase.

### D79. The multimeter

Three sockets, COM, VΩ and A. Voltage is measured through 10 MΩ. The 0.1 Ω shunt between A
and COM is always there, as in a real meter, so that the classic mistake (the A socket across
a supply) does what it really does: more than 10 A blows the fuse, and the meter is dead until
Reset. Resistance and continuity are measured with 0.5 V behind 1 kΩ (too little to turn on
a junction in the circuit), the diode test with 3 V behind 1 kΩ. DC readings average over
200 ms, AC readings are the true RMS of the alternating part over 200 ms. The display reads
"OL" above 50 MΩ and for a diode that does not conduct, and "OPEN" in continuity above 50 Ω.
There is no beeper.

### D80. The oscilloscope

- **Samples.** Each channel is recorded at every step the solver takes (at least forty per
  period of a sine, more where the circuit needs it) and sent to the page with the frames.
  The screen draws those samples; with more samples than pixels, each column of pixels is drawn
  from its lowest to its highest sample.
- **Trigger.** Edge, level, and auto / normal / single. The trigger moment sits a fifth of the
  way across the screen. In auto mode the screen shows the latest stretch when no trigger was
  found in the last two screens or quarter of a second, whichever is longer. From 200 ms per
  division the trace rolls and no trigger is waited for.
- **Measurements** are made over what is on the screen: minimum, maximum and peak to peak;
  frequency from the upward passes of the middle level, with hysteresis; mean, RMS and duty
  over whole periods when there are any. The peak of a rounded crest is taken from the
  parabola through its three highest samples; at a corner the highest sample stands.
- **Settings** (time base, scales, trigger, cursors) are a way of looking. They are kept for the
  session and not saved in the project, whose shape SPEC 5.1 fixes.
- While its tab is open, the tools panel takes the full width of the window.

### D81. Displays

An instrument's display is blank while the circuit is not running, like that of an instrument
without power (D57). While it runs, the 2D view writes the readings into the text elements of
the part's drawing that carry the ids `mode`, `volts`, `amps` (supply), `line1`, `line2`
(generator), `function`, `reading` (multimeter). In the 3D view, where the drawing is a
picture on the part, the same text is shown as a tag over the instrument. The inspector shows
it too.

### D82. Not in this milestone

- USB 5 V and wall-adapter supplies (SPEC 13) are plain parts and come with the rest of the
  P0 library in M10; the 9 V battery exists since M3.
- The logic analyzer is P1 in SPEC 13 and is not planned for the first release.

## Milestone M7

### D83. Where the app finds parts, and which wins

A part comes from one of four places, all through the same loader: the built-in library, the
repository's `public/parts/` (SPEC 15.7), the user's library kept in IndexedDB (SPEC 15.4), or
a project that embeds it. When two places know the same id, the more permanent one wins:
built-in, then repository, then the user's library, then a project's copy. A user's part
cannot take the id of a built-in or repository part; the import says so and suggests another
id. Built-in parts are not embedded in saved projects; all others are, so a project opened
elsewhere keeps working (SPEC 15.5).

### D84. `public/parts/` is listed at build time

A static site cannot list a folder. A small Vite plugin writes `parts/index.json` with the
names of the `.part.json` files in `packages/app/public/parts/` (served by the dev server as
well), and the app fetches the list and the files at start-up. A broken file there is reported
in a notice and left out. `npm run parts:check` validates the folder with the library.

### D85. Importing: what is checked, what can be added

The file is loaded and its self-tests are run before anything is shown. A file that is not a
valid part is listed with every error and its path, and nothing is added. A part whose
self-test fails or cannot run is refused (SPEC 8.10: "self-tests pass"). A self-test of a kind
of part this build cannot simulate yet (scripts before M8, boards before M9) is shown as "not
run in this build" and does not block the import; the command-line tool reports it the same
way (it used to count as a failure).

### D86. Same id: Replace, Keep both, Cancel

SPEC 15.5 names the choice for "same id, higher version". The same three buttons are offered
for any other definition with the id already in the user's library, with the versions stated
(newer, older, or the same number with different contents). An identical file is recognised
and nothing is offered. "Keep both" adds the file under `<id>-v<major>-<minor>-<patch>` and
names it "<name> (<version>)". "Duplicate" adds `<id>-copy` named "<name> (copy)". Deleting a
part that the open project uses keeps the project's copy, marked "Project" in the library.

### D87. Export all is a stored zip

"Export all custom parts" (SPEC 15.6) writes a zip archive without compression: a few
kilobytes of text need none, every tool reads it, and no dependency is needed. Names are UTF-8.

### D88. Comments and trailing commas are tolerated in a part file

The format stays JSON. The loader removes `//` and `/* */` comments and commas before a
closing bracket before parsing, keeping line and column numbers, so that the commented
reference parts (`docs/part-examples/*.part.jsonc`) load as they are and an author's habits
do not stop an import. Nothing else beyond JSON is accepted. The command-line tool also picks
up `.part.jsonc` files in a folder.

### D89. A part's own rule replaces the generic wiring check of the same id

The runtime checks already stood back for a part that declares a rule with the same id
(D69). The wiring checks now do the same, so that the guide can promise it in one sentence.

### D90. The authoring kit is tested against the code

`tests/authoring-kit.test.ts` (SPEC 19.5): every complete part in the guide (fenced as
`json part`) loads without warnings and passes its self-tests; every JSON snippet parses; every
element type, expression function, pin type, category, control type, model kind and schema
field the code knows appears in the guide; every reference part loads as it is and passes
what this build can run; the checklist covers every block of a file.

### D91. The acceptance test of M7 was run by an author who saw only the guide

A separate agent was given `COMPONENT_FORMAT.md`, the checklist, the reference parts and the
datasheet figures of a GL5528 photoresistor, and no access to the code. Its file validated on
the first run. It is kept as `e2e/fixtures/acceptance-ldr-gl5528.part.json` and the browser
test imports it through the app, runs it in a circuit and turns its light level. The agent's
list of unclear points led to these additions to the guide: when a part's own rule replaces
`PART-OVERPOWER`, how to rate the voltage across a two-lead part, what unset controls are in a
self-test, what `P()` means there, how arithmetic behaves at 0, a pattern for a resistance
that follows a control, and what to do without a datasheet address.

### D92. Found while testing: the part tool exited before checking a script

The command-line tool ran the script check in a worker thread that it had detached from Node's
event loop, so with a part that has a script the process ended before the answer arrived. Its
tests ran inside a live test process, which hid this. The worker now keeps the process alive
until the tool disposes of it, and a test runs the real command on a scripted part.

### D93. Found while testing: a long dialog hid its buttons

The import card of a part with many pins and tests was taller than the window, and the
dialog's buttons were pushed below it, out of reach. The wide dialog now keeps to the window
and scrolls its body.

### D94. The transistor's base-emitter reverse rule is judged over 1 ms

Found during the M7 full check: once, in the browser, releasing the button of the M4 motor
circuit raised `BJT-VEB-REVERSE`, with no damage (a damaging rule must hold for its
`afterSeconds`). Once the button opens, the base of the transistor is held only by a 1 TΩ open
contact, and a single solver step put it more than 6 V below the emitter. It could not be
reproduced in Node across 72 press and release timings. A reversed base-emitter junction is a
wiring condition that lasts, so the rule now judges the 1 ms average (2N2222A version 1.0.1),
as SPEC 10.4 asks of runtime rules. `BJT-VCE-BREAKDOWN` stays instantaneous on purpose: a real
inductive spike across the transistor is short and must be caught.

### D95. Part format 1.3: a scripted test master in self-tests

SPEC 18 asks that protocol parts "pass self-tests driven by a scripted test master", and the
1.2 format had no way to write one. 1.3 adds a circuit entry `{ "ref", "master": { "pins",
"volts", "source" } }`: a behavior script with pins of its own, on its own logic supply, and
`master.<key>` and `state.<key>` in expectations (the master's and the part's script state).
Files of 1.0–1.2 load unchanged. The schema, `docs/COMPONENT_FORMAT.md` and every library part
and reference part were brought to 1.3; the owner is told in the final report (SPEC section 0).

### D96. How logic pins meet the analog solver

Every logic pin of a scripted part is one solver element with the terminals pin, supply,
ground and reference: a Thévenin driver (`logic.rOut`) or high impedance when it drives, and
a threshold sensor with hysteresis on the pin voltage when it reads (SPEC 6.3, mixed nets).
The solver stops exactly at a level crossing and at every `ctx.after` deadline, so edges are
timed to the step, and steps may shrink to 1 ns around them (`SCRIPTED_SOLVER_OPTIONS`). A
logic pin always counts as joined to its supply and ground, so that a pin is never an island
of its own for the wiring checks.

### D97. The event-driven digital-only kernel waits for the performance pass

SPEC 6.3 describes a separate event kernel for nets with only digital pins. In M8 every net
goes through the analog solver with the logic-pin elements of D96, which is exact (the levels
are real voltages, so a missing pull-up or a weak driver behaves as it would) and, for the
parts of this milestone, fast enough to run in real time: the M8 bench (a 555, an ultrasonic
sensor and an LCD) runs at 100 % speed. Firmware that toggles pins at MHz rates will need the
event kernel; it is part of the performance work of M9 (the digital fast path) and M10 (SPEC
6.5), and the targets of 6.5 decide when it is done.

### D98. Protocols are decoded by the host, not by scripts

`ctx.i2c`, `ctx.spi` and `ctx.uart` are decoded in the simulation thread from the pin edges,
and the script only sees whole bytes. A script that bit-banged a bus would need a call into
the sandbox for every edge; decoded on the host, a byte costs one call. The decoders drive and
read the real pins: an I2C device acknowledges by pulling SDA low through its open drain, so a
bus without pull-ups fails as it would on the bench. `ctx.onewire` is not offered yet: no P0
part needs it (the DHT22 protocol is timed with `watch` and `ctx.after`), and using it is a
clear script error rather than a silent no-op.

### D99. Fixes to the script machinery found while building the M8 parts

- `ctx.pwm(pin)` turned on a watch of both edges of the pin, overriding the edge the script
  had asked for: the 555's counter saw twice as many calls as it should. The host measures
  duty and frequency on every edge anyway; asking for them now changes nothing.
- A script loaded again under the same key (a reset) got the browser's cached module, with its
  module-level variables as they were. Each load now has a URL of its own.
- The self-test bench added the part's pin elements to the circuit without registering them
  with the part, so `I()` at a scripted pin read 0 and element parameters did not follow
  `state.*`. It now wires them as the simulation does.
- Script issues raised with `ctx.raise` failed a self-test as if the script had crashed. Only a
  script error, a timeout or an endless loop of pin changes fails one now.

### D100. Averaging windows are sampled at every step, whatever the branch

`t() > 0.1 && avg(V('VCC', 'GND'), 0.1) < 4.5` never fired: while `t() > 0.1` was false the
`avg` was not evaluated, so its window was never fed and stayed at zero, and once the
condition turned true it compared a window that had missed its whole history. Every window of
an expression is now brought up to date at every step before the expression is evaluated,
inner windows first, and a branch only decides which values are read. The window's
convention is unchanged and is now in the guide: the time before the start counts as zero, so
that a power-up spike does not look sustained, and a rule about a low average waits for its
window (the SG90 reference servo does).

### D101. Screens are a rectangle of the drawing, in 2D and 3D

`visual.display.selector` must pick one `<rect>` with plain-number geometry and no transform.
The loader turns it into millimetres; the 2D view lays the picture over it as an image scaled
without smoothing, and the 3D view puts a texture of the same picture on the top of the highest
solid under the rectangle's middle (the glass). One rectangle serves both views, and the rule
is checked when the part loads, so an author learns of a selector that cannot work at once.

### D102. The LCD and OLED pictures are drawn by their scripts, with an original font

The HD44780-compatible LCD carries a 5 × 7 character set drawn for this project, covering
ASCII and the degree sign and the full block. The I2C backpack version accepts commands
without a busy wait (`SHORT_BUSY` 0): a PCF8574 at 100 kHz cannot write a nibble faster than
the controller finishes, so a real backpack never meets the busy state and the model would
only slow down for nothing. The parallel LCD keeps the 37 µs and 1.52 ms busy times and warns
of a write while busy (`LCD-WRITE-WHILE-BUSY`), as a real one silently loses it.

### D103. The part library is a chunk of its own in the build

The seven M8 parts brought the start-up code chunk past the 800 kB warning. The built-in part
files are data, so the build puts them in a chunk of their own that downloads beside the code
at start-up; nothing is loaded later than before.

### D104. Found while testing: numbers left over from a computation

The oscilloscope showed the minimum of a 555's output as "-2.31e-291 pV". A value smaller than
a thousandth of a pico-unit is now shown as 0, as three significant digits of it would be.

## Milestone M9

### D105. An emulated chip meets a scripted part's bus byte by byte

When the ATmega328P's TWI (I2C) or SPI peripheral sends to a scripted part whose protocol
device sits on the nets of the chip's bus pins, the two exchange whole bytes, timed by the
bus clock the program set, instead of every clock edge going through the solver. Edge by
edge, one OLED picture would be about a hundred thousand solver steps. The device behaves as
it does on the wires (an I2C write reaches the script at the next START or STOP, a read asks
the script for each byte), and the program sees the same acknowledgements and answers. Any
other part on those nets, or none, gets the real edges on the pins.

### D106. How far the chip runs ahead of the circuit

The chip runs ahead of the solver until an output changes (on a pin anything is wired to), a
bus transfer needs an answer, 100 µs pass (SPEC 6.4's quantum), or another part needs the
circuit to stop. The change is applied at its own moment, and the chip then waits one clock
for the circuit to settle, so a pin it reads straight after writing has the new level. An
input that a scripted part, a control or the user changes is seen at the right instruction;
one that a free-running analog circuit makes on its own reaches the program at most 100 µs
late. SPI with no byte-level device clocks the bits out on the pins and reads MISO as it
stands when the byte starts: enough for a shift register, not for an analog SPI slave built
from discrete parts, which no library part is.

### D107. Project file version 2: the board's program and mode

`firmware` gains `mode` (`program` or `scripted`), `program` (the compiled `.hex` with its
name, and a fingerprint of the sources when it was built here) and `board` (the board it
runs on; the first board when absent). A program is kept in the project so that a project
opens and runs as it was saved, without a compiler. A version 1 file has none of these and
reads unchanged.

### D108. A board with no program is driven from its pin panel

A board without code (and every board other than the one the code runs on) shows a pin panel
in the Inspector: each pin's mode (input, input with pull-up or pull-down, output, PWM),
its level or duty, and what the chip reads back: the voltage, the logic level and, on an
analogue pin, the converter's count. This is SPEC 7.3's P0 for the ESP32; the same panel
serves the Uno and the Nano, so wiring can be checked before any code exists. Input-only
pins are offered the input modes only. Settings are stored with the part as control values
named `panel:<pin>.<field>`, so they are saved with the project and change a running circuit
at once; the part's model never sees them.

### D109. Scripted mode: an Arduino-like JavaScript sketch, labelled as such

Scripted mode runs `sketch.js` in the same sandbox as part scripts, through an adapter with
the Arduino API (`pinMode`, `digitalWrite`, `digitalRead`, `analogRead`, `analogWrite`,
`tone`, `millis`, `attachInterrupt`, `shiftOut`, `Serial`, `Wire`, `SPI`, and `ledc*` for the
ESP32). JavaScript cannot block, so `delay` and the bus calls are awaited:
`await delay(500)`. It runs on every board, the ESP32 included, and the Code tab and the
Inspector always say "Scripted mode — not real firmware". A program uploaded for an ESP32
is not emulated (SPEC 7.3, 20.2), and the board says so (`MCU-NOT-EMULATED`) and falls back
to its pin panel.

### D110. Boards are powered as if plugged in to USB

A board's own elements include a 5 V USB supply (0.5 A, the USB limit) and its regulator, so
a board on the bench is powered without wiring a supply, as it is on a desk. Drawing more
than the USB port gives pulls the 5 V down and raises `BOARD-USB-OVERLOAD`; the rule waits
10 ms after the start, for its 10 ms average to fill (D100).

### D111. When new code takes effect

As in Wokwi, an edited sketch takes effect the next time the circuit starts. A new build or
upload is a new program: a running circuit starts again with it. The Serial Monitor keeps its
text across that restart, as the Arduino IDE's does across an upload, and is cleared when the
circuit is started from stopped.

### D112. The build service

`tools/build-service` runs arduino-cli as a separate process (it is GPL-3.0; nothing of it is
linked or shipped), on `127.0.0.1:3220`, and answers only pages served from this computer,
plus origins the user names with `--allow-origin` (a copy of the app on the web). It compiles
one sketch at a time in a temporary folder and installs the libraries `libraries.txt` lists.
The page calls it only when Build is pressed, never at start-up, so the app makes no request
off its own origin unless the user asks for a build. The Uno and the Nano are built with the
official cores' board names; the Nano is the current bootloader's (`atmega328`).

### D113. The SG90 servo

The servo turns at 600 °/s (0.1 s per 60°, the datasheet's figure at 4.8 V) towards the
angle the last pulse asks for, 0.5 ms for 0° to 2.4 ms for 180°. The Arduino Servo library
sends 0.544 ms for `write(0)`, which the model reads as 4°: the library's and the servo's
ends do not match exactly, as on the bench. It draws 6 mA holding still and 150 mA while it
moves; stalling, the load on the horn and slower turning at lower supply are not modelled
and the part's notes say so. Its signal pin is a logic input, so wiring it straight to a
board pin is right, and `LOAD-ON-GPIO` no longer looks at a load's logic inputs.

### D114. Found while testing M9

- The SSD1306 dropped a command whose argument came in the next I2C transfer, as the
  Adafruit driver sends some of them; the OLED stayed dark (part version 1.0.1).
- A pin-panel setting made the wiring check rebuild the board without its own elements, so
  the strapping-pin warning vanished and the enable pin looked floating.
- Choosing scripted mode showed the starting sketch in the editor but did not save it, so the
  board did not run it.
- The board's unused input-only pins (GPIO34–39) were reported as floating inputs. A
  microcontroller pin wired to nothing is just unused (`PIN-INPUT-FLOATING`).
- The pin panel and the pin table broke pin names and headings letter by letter in a narrow
  Inspector.

### D115. The code editor is loaded when the Code tab is first opened

Monaco is about 2.8 MB. It is a chunk of its own, fetched the first time the Code tab opens,
with a plain text area until it is ready; start-up is unchanged. The build's chunk-size
warning limit is raised to fit it and three.js (D103).

## Milestone M10

### D116. Sparse LU replaces the dense solver (supersedes D29)

The matrix of a circuit is mostly zeros, and which entries can be non-zero is fixed by its
topology. The stamper now records every entry it writes in a `MatrixPattern`, which only grows
(a device that stamps a new entry later simply adds it). `SparseLu` factors along that pattern:
partial pivoting by column in natural order, row and column adjacency lists that take the
fill-in, and a `clear()` that resets only the entries in use. The interface is unchanged, so
`DenseLu` stays for tests and cross-checks. Measured on the development machine with D29's
150-node ladder and 30 diodes: 40 % of real time before, 191 % after; linear, 548 %. Small
circuits gain little and lose nothing. SPEC 6.5's analog target is met.

### D117. Op-amp bandwidth and slew rate; format version 1.4

D23's op-amp answered instantly, so with positive feedback (a Schmitt trigger, a relaxation
oscillator) its equations have two stable answers and Newton jumps between them: the solver
halved its step to nothing and stopped. A real op-amp has a dominant pole; the five-node
`opamp` now takes `gbw` (Hz), the gain-bandwidth product, which puts one there
(`tau = gain / (2π·gbw)`, integrated with backward Euler, so it adds no unknown to the matrix),
and `slewRate` (V/s, needs `gbw`), which limits how fast the output may move in one step. With
either, positive feedback snaps over cleanly and the hysteresis thresholds match the hand
calculation within 0.05 V; a relaxation oscillator's period matches 2RC·ln 2 within 6 %. Without
`gbw` the element is exactly D23's. These two parameters are an addition to the part format
(SPEC section 8), so `schemaVersion` goes to `"1.4"` and the loader refuses them in an older
file; every built-in part and the reference examples are written as 1.4, and 1.0 to 1.3 still
load unchanged. The LM358 uses 1 MHz and 0.3 V/µs (datasheet typicals) in place of the
capacitors it used to fake its slew with.

An op-amp with no supply now holds its output between its supply pins, not below the negative
one.

### D118. Retrying a failed step may go below the smallest time step

`dtMin` stays the smallest step the solver plans; when a step fails to converge it may now be
retried down to `dtRetryMin` (1 ns by default) before the circuit is reported as not converging.
A comparator snapping over needs a few such steps; it costs nothing when nothing snaps.

### D119. Breakpoints a rounding error apart are one instant

Two waveforms whose edges fall at 0.03 s and 0.030000000000000002 s gave a step of 1e-18 s,
which no circuit solves. Breakpoints, step ends and the caller's own target are now one instant
when they are within `max(1e-12 s, 1e-14 · t)`; the solver lands exactly on the target.

### D120. The gallery and My projects

- The examples are ordinary `.circuit.json` files in `examples/`, bundled into the build
  as a chunk loaded when one is opened; the app's list (`examples/gallery.ts`) adds a title, a summary, what to
  try and tags. A test opens every example, checks that its wiring is clean (but for "What's
  wrong with this circuit?"), runs it and checks the behaviour it promises.
- Opening an example opens a copy with a new id, so changing it never changes the example and
  each opening is a project of its own in My projects.
- My projects lists every project saved in this browser, newest first, with when it was last
  saved; the open one is marked and cannot be deleted. Deleting asks first.
- The examples with a microcontroller carry their compiled program, so they run without the
  build service.
- The weather station uses the DHT22 and the I²C LCD, the parts the library has.

### D121. Small performance changes

- The run-time rules keep the set of a part's own rules instead of building it at every step.
- A rule's averaging window keeps the area under its samples up to date as
  samples come and go, instead of adding them all up at every step.
- A microcontroller pin, whose direction the program decides, is not checked against the pin
  type of what it is wired to by the static wiring check (`PIN-TYPE-CONFLICT` and the like).

### D122. Remaining P0 parts

BC547, BC557, 2N7000, IRLZ44N, both RGB LEDs, the active and passive buzzers, the 5 V relay
module, the LM7805 and AMS1117-3.3 regulators, the LM358, the GL5528 photoresistor and the
10 kΩ NTC thermistor are in the library, 50 parts in all. Each has the notes, datasheet
figures and self-tests of section 17. Choices worth knowing:

- The relay module is active low, as most are: a PNP driver with its emitter on VCC, the coil
  (70 Ω, 150 mH) and its flyback diode are solved with the circuit.
- The buzzers make no sound in this version; they show when they would sound, and the passive
  one measures the frequency it is driven at. Audio is a P1 item (SPEC section 14).
- The regulators are built from an op-amp error amplifier, a pass junction and a current
  limiter, so dropout and the input current come out of the circuit.

The Arduino Mega is listed as P0 in the table of SPEC section 3 but as P1 in section 14 and in
milestone M11; it is left for M11.

### D123. The speed shown is measured over the last second

The run loop computes in whole 1 ms quanta and in slices of at most 12 ms, so one frame may
be a little behind the wall clock and the next catch up. The speed used to be an average of
each frame's own ratio, cut at 100 %: the frames that caught up were cut and the ones behind
were not, so a circuit that kept up exactly (the shift register: 5.0 s simulated in 5.0 s)
showed 86 to 99 %. The speed is now simulated time over wall time across the last second of
frames, at most 100 %.

### D124. An op-amp with no supply drives nothing

D117's unpowered op-amp still held its output 1 mV (its minimum half swing) from its lowest
supply pin. In a regulator whose input was wired to nothing, that pulled the open input to
-1 mV, and the pin check reported the input below its 0 V minimum and the part damaged. Below
the minimum swing the output's reach now shrinks with the supply, to nothing at none; the open
input reads 0 V.

### D125. Part scripts look at the circuit on whole milliseconds

The relay module and the active buzzer looked at their supply every √2/700 s and √2/1000 s, so
that the look would never fall on an edge elsewhere. Each look between the run loop's 1 ms
steps is a solver step of its own for the whole circuit and a call into the script thread: 13
unwired parts on the bench ran at 83 % of real time. They now look every 2 ms (13 parts:
over 1000 %). A look that falls on an edge reads one side of it, the same side every run, and
the next look 2 ms later sees the other. The format guide tells authors to use whole
milliseconds.

### D126. Every part alone on the bench, checked

Every part of the library was run alone, wired to nothing, looking for issues it should not
raise. Besides D124, the SG90 servo warned that its supply was too low (it "twitches and
loses position") with no supply at all; like the relay and the buzzer, it now warns only
when it has some supply, above 0.5 V and below its 4.5 V minimum (part version 1.0.1).

In the final run-through, a build message ("the build service is not running") stayed in the
Code tab after another project was opened. The Code tab now starts afresh with each project.

### D127. Contact shadows are computed from the part file, not rendered

The sun's shadow map gives each part a hard, offset shadow, but nothing under it: a part looked
pasted on the bench. Every 3D model now carries a soft contact shadow, a darkening of the
surface right under and around it. It is worked out in JavaScript from the solids of the part
file when the model is first built: each solid that comes within 3 mm of the surface leaves its
footprint (box, disc, polygon, or the lowest stretch of a tube), weighted by how close it comes,
rasterised at up to 10 px/mm and blurred twice, once tight (the core) and once wide (the
spread). It is one transparent texture per kind of part, shared by every copy, drawn just above
the surface the part stands on. A second render pass or screen-space ambient occlusion would
have done the same at a cost every frame, which the software renderer of CI and of computers
without a graphics card cannot afford (D129). Nothing of the part file changes.

### D128. A lamp's glow comes from its own emissive binding

A lit LED used to brighten its own surface only. The renderer now looks in each part file for
its lamps: the emissive bindings whose expression reads a current or a voltage (`I(` or `V(`),
grouped by expression, whose solids together are at most 8 mm across and whose colour is not
black. Each lamp gets a halo (a sprite facing the camera) and a pool of light on the surface
under it, in the lamp's colour, whose opacity is the binding's own level, the same number that
drives the emissive surface. A lamp that is dark in the simulation has no glow; a burnt one
never glows again. A backlit display window, a buzzer's sound indicator and a warm thermistor do
not pass the test and get no glow. No number of the simulation is invented: the glow is only a
second picture of the binding's level, the way SPEC 10 allows a binding to drive appearance.

The lens of an LED is now clear plastic (transmission, in the realistic look), with the colour
of its plastic; lit, it glows in the pure, saturated hue of that colour and lets less of the
room through, or the mix would wash a red LED out to pink.

### D129. Two looks for the 3D view: Realistic and Fast

The realistic look (soft shadow map of 2048 pixels, clear lenses, clear-coated plastic and
boards, rounded edges at full tessellation, a grained bench, relief of the breadboard holes,
up to twice the screen's pixels) is too slow on a computer without a graphics card: there the
browser draws WebGL in software (SwiftShader, llvmpipe). The view starts in **Realistic** on a
graphics card and in **Fast** on a software renderer, recognised by the name WebGL gives its
renderer. A switch at the bottom right of the 3D view changes it; the choice is kept in the
browser (`circuit-sim:graphics`) and wins over the guess from then on. Fast keeps rounded edges,
contact shadows and the glow, with fewer segments, plain materials, a 1024-pixel shadow map and
the screen's own pixel count.

Measured at 1366×768 while turning the camera: on a graphics card every example stays at 60
frames a second, in both looks. With the software renderer and Fast, Blink an LED went from
29.5 to 27 frames a second and the 74HC595 LED bar and the LCD example did not change (19 and
26). The same Fast look draws the 2D bench without shading (D130).

### D130. Light and shade on the 2D bench

Each part drawing on the 2D bench is drawn through an SVG filter that lights it from the upper
left (diffuse and a faint specular light over its own edges) and drops a soft shadow down and to
the right; a breadboard or a board (over 1200 mm²) gets the shadow only, because lighting its
many holes made it busy. Each wire gets a shadow under it and a highlight along it. The
drawings themselves (part files, SPEC 8) are unchanged. In the Fast look none of this is drawn.
Zooming the busiest example stays at 60 frames a second with and without a graphics card.

### D131. The Potentiometer example keeps up with real time

Measured again in headless Chromium at 1366×768, simulated time over wall time, second by
second: on the live site three runs read 100 % (2D); a local build before and after the realism
work read 100 % in 2D, in 3D, and in 2D with the processor slowed three times (each second
between 97 and 103 %). The earlier 92 to 96 % could not be reproduced; the most likely cause is
the first seconds after Run, while the program and the solver warm up, or a busy machine. Run
headless with no drawing, the example runs at 193 % of real time, so there is room to spare.
Nothing was changed for it.
