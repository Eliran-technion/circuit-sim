# Electronics Simulator — Product & Technical Specification

**Audience:** Claude Code (implementing agent)
**Working title:** `circuit-sim` (rename freely; keep the repo name stable once chosen)
**Spec version:** 1.0 — 2026-12-04
**Owner:** Eliran Dayan

---

## 0. How to work with this document

1. Read the whole document before writing code. Sections 8–10 (part package format, behavior API, rule engine) are a **contract** — other tools will generate files against them. Do not change them silently; if a change is needed, bump `schemaVersion`, update `docs/COMPONENT_FORMAT.md`, and tell the owner.
2. Work milestone by milestone (section 18). At the end of each milestone: all tests green, a short demo note in `docs/progress/M<n>.md`, a commit, then stop and ask for review.
3. Language: all code, comments, docs and **the whole UI are in English**. Talk to the owner (questions, summaries, review requests) in **Hebrew**.
4. Git: the owner is new to git. Do the git work yourself (init, branches, commits per milestone, push). Never leave him manual git steps.
5. When something is ambiguous, prefer the behavior of the reference products (section 2). If it is still ambiguous and expensive to undo, ask; otherwise decide, write the decision into `docs/DECISIONS.md`, and continue.
6. No fake physics. Every number shown to the user (voltage, current, power, brightness, "burned" state) must come from the solver or the emulator — never from per-component shortcuts or hardcoded results.

---

## 1. Product summary

A browser-based electronics lab: place real-looking parts on a virtual breadboard, wire them, write firmware for a microcontroller, press **Run**, and watch the circuit behave as it would on the bench — including what goes wrong.

Three pillars:

| # | Pillar | One-line definition |
|---|--------|---------------------|
| 1 | **Simulation** | Mixed analog + digital + microcontroller-firmware simulation, interactive in real time. |
| 2 | **Extensible part library** | Any part is a single `.part.json` file. Uploading the file in the UI adds the part to the library. Built-in parts use the exact same format. |
| 3 | **Electrical sanity ("logic")** | The app warns about invalid connections while wiring, and reports/visualises overstress and damage while running — with the reason and the fix. |

Primary user: a mechanical-engineering student and hardware maker who works with Arduino, ESP32 and Raspberry Pi boards and wants to validate wiring and firmware before touching real hardware.

---

## 2. Reference products and feature parity

Target: roughly the union of **Wokwi** (firmware-centric, 2D, browser) and **CRUMB Circuit Simulator** (analog-centric, breadboard realism, visual analysis). Parity means equivalent capability, not copied UI, code or assets (section 4.4).

Priority: **P0** = must exist for v1.0, **P1** = v1.x, **P2** = later / optional.

| Capability | Wokwi | CRUMB | This project |
|---|---|---|---|
| Runs in the browser, no install | yes | no | **P0** |
| Breadboard with real internal strip connectivity | basic | yes | **P0** |
| Analog circuit simulation (R, C, L, diodes, transistors, op-amps) | limited | yes (SPICE-based) | **P0** |
| Interactive parts while running (buttons, pots, switches, sensor sliders) | yes | yes | **P0** |
| Real firmware execution on an MCU | yes | yes (basic) | **P0** Uno/Nano/Mega, **P1** Pico, ESP32 staged (section 7) |
| Code editor + build + serial monitor | yes | basic | **P0** |
| Parts: LEDs, RGB, buzzers, displays, sensors, servos, steppers, relays, keypads, addressable LEDs | yes | partial | **P0** core set, **P1** rest (section 14) |
| Logic ICs (74xx), 555, counters, shift registers, op-amps, memory/EEPROM | few | yes | **P0** 555 + op-amp + 74HC595, **P1** rest |
| DC supply with adjustable voltage / current limit, signal generator | no | yes | **P0** |
| Multimeter | yes | yes | **P0** |
| Oscilloscope | no (logic analyzer) | yes | **P0** |
| Logic analyzer | yes | logic view | **P1** |
| Voltage / current / logic overlay on wires | no | yes | **P0** voltage + current, **P1** logic |
| Audio output (buzzers, speakers) | yes | yes | **P1** |
| Custom parts added by the user | custom chips (C/WASM) | no | **P0** — single-file `.part.json` |
| Invalid-connection warnings (ERC) | no | no | **P0** — differentiator |
| Component overstress / damage | no | partial | **P0** |
| Save / load / export project | yes | yes | **P0** |
| 3D bench view | no | yes | **P2** (keep the render layer swappable) |
| WiFi / BLE / network simulation | yes | no | **P2** |
| Debugger (GDB), CI CLI | yes | no | out of scope |

---

## 3. Non-goals (v1)

- PCB layout, Gerber export, autorouting.
- RF, transmission-line, thermal or EMC simulation; accuracy above ~1 MHz.
- Accounts, cloud storage, collaboration, any mandatory backend.
- SPICE netlist import/export (keep the solver API clean enough to add later).
- Mobile-first layout (must not break on a tablet, but desktop is the target).

---

## 4. Key decisions

### 4.1 Stack
- **TypeScript (strict)**, **Vite**, **React**, **Zustand** for state, **Vitest** + **Playwright** for tests.
- Rendering: **SVG** for parts and wires on a pan/zoom canvas (parts ship their own SVG; hit-testing and styling come for free). Instrument plots (scope) on `<canvas>`.
- Simulation runs in a **Web Worker**; the UI thread only renders snapshots.
- Persistence: **IndexedDB** (projects, custom parts, settings). Files for import/export.
- Static site. Deployable to GitHub Pages. Works offline after first load.
- Code editor: **Monaco**.

### 4.2 Solver: own real-time MNA engine (not ngspice-WASM)
Interactive simulation needs mid-run topology changes (switch flips, wire added, part burned open), behavioral parts and tight coupling with MCU pin events. A Falstad-style Modified Nodal Analysis engine written in TypeScript gives that control. Hide it behind a `Solver` interface so an ngspice-WASM backend could be added later for offline/accurate analyses.

### 4.3 Firmware: real emulation where an open emulator exists
- AVR (Uno/Nano/Mega): `avr8js`.
- RP2040 (Pico): `rp2040js`.
- ESP32: no drop-in browser emulator — staged approach in section 7.3.
- Compilation cannot happen in a static page. Provide (a) **upload `.hex` / `.uf2` / `.bin`**, always available, and (b) an optional **local build service** (`tools/build-service`, small Node server wrapping `arduino-cli`) that the editor's **Build** button calls on `localhost`. The UI detects whether the service is up and explains how to start it if not.

### 4.4 Licensing and originality
- Check the license of every dependency before adding it and record it in `docs/THIRD_PARTY.md`. Prefer MIT/BSD/Apache.
- Do not copy code, artwork, part graphics or text from Wokwi, CRUMB or other proprietary products. Draw original SVGs.

---

## 5. Architecture

```
packages/
  core/          # pure TS, no DOM: netlist, solver, digital kernel, scheduler, ERC, damage
  parts/         # part loader, JSON Schema, expression language, behavior sandbox, built-in library (*.part.json)
  mcu/           # board adapters: avr8js, rp2040js, scripted boards; peripheral <-> pin bridge
  app/           # React UI: canvas, library, inspector, problems panel, instruments, editor
tools/
  build-service/ # optional local arduino-cli wrapper
  part-cli/      # validate / test / preview a .part.json from the terminal
docs/
  COMPONENT_FORMAT.md   # authoring guide (deliverable, section 19)
  DECISIONS.md, THIRD_PARTY.md, progress/
```

Rules:
- `core` and `parts` must run headless in Node (tests, CLI) and in a Worker.
- The UI never computes electrical values; it sends commands (`addPart`, `connect`, `setControl`, `run`, `pause`) and receives snapshots + issue lists.
- One-way dependency: `app → mcu → parts → core`.

### 5.1 Data model (single source of truth)
```
Project { id, name, schemaVersion, parts: PartInstance[], wires: Wire[], firmware: {...}, embeddedPartDefs: PartDefinition[], settings }
PartInstance { instanceId, partId, partVersion, position, rotation, props, controlValues, damageState }
Wire { id, from: PinRef, to: PinRef, color, path }
PinRef { instanceId, pinId }            // breadboard holes are pins of the breadboard part
Net  = connected set of pins (union-find over wires + each part's internal "bus" connections)
```

---

## 6. Simulation core

### 6.1 Netlist extraction
- Build nets with union-find over wires and over each part's declared internal connections (breadboard strips, header pass-throughs, multi-pin grounds).
- Recompute incrementally on every edit and on every runtime topology change.

### 6.2 Analog engine (MNA)
- Unknowns: node voltages + branch currents of voltage-source-like elements.
- Primitive elements (stamps): resistor, capacitor, inductor, independent V/I source (DC, sine, square, PWL), diode (Shockley + series R + breakdown), BJT (Ebers–Moll), MOSFET (level 1, with body diode), switch, VCVS/VCCS/CCVS/CCCS, ideal/railed op-amp, Thevenin digital driver, behavioral current/voltage source driven by an expression.
- Nonlinear solve: Newton–Raphson with voltage limiting, `gmin` to ground on every node, source stepping fallback. Reuse LU factorisation when the circuit is linear and unchanged.
- Integration: trapezoidal with backward-Euler fallback on ringing/discontinuities.
- Timestep: adaptive, bounded `[1 µs, 1 ms]` by default; forced breakpoints at digital edges and control changes.
- Every element exposes `V`, `I`, `P` per terminal for probes, rules and damage.
- Solver failures are user-facing information, never crashes: singular matrix → identify the offending loop/node and raise an ERC issue (e.g. two ideal sources in parallel, floating island).

### 6.3 Digital kernel and mixed-signal bridge
- Classify each net every time topology changes:
  - **Digital-only net** (only digital pins + pull resistors): resolved by an event-driven logic kernel with timestamps (states `0, 1, Z, X`, drive strength, open-drain wired-AND). No MNA involved. This is what makes SPI, I²C, UART, addressable LEDs and PWM fast and exact.
  - **Mixed/analog net**: digital outputs appear as Thevenin drivers (`V_OH/V_OL`, `R_out`) or high-Z; digital inputs sample the node voltage through `V_IL/V_IH` thresholds with hysteresis and report `X` in the forbidden band.
- A net migrates between classes automatically (e.g. someone adds an LED to an SPI line).

### 6.4 Scheduler and time
- Single simulation clock (ns resolution). Co-simulation quantum default 100 µs: MCU cores run a quantum, emit timestamped pin events, analog engine advances to the same time.
- Speed control: real-time target, with a visible "simulation speed: 37 %" indicator when the machine cannot keep up. Pause, single-step, reset.
- Deterministic: same project + same inputs → same results. Randomness only via a seeded generator.

### 6.5 Performance targets
- 150 nodes / 300 elements analog at ≥ real time on a mid-range laptop.
- Arduino Uno emulation at 16 MHz at ≥ 100 % speed with a 20-part circuit.
- UI at 60 fps while running; snapshots throttled to 30–60 Hz.

### 6.6 Verification
- Golden tests in `core` against analytic results (tolerance ≤ 1 % unless noted): voltage divider, RC charge curve, RL step, RLC resonance frequency, LED + resistor operating point, diode clamp, zener regulator, BJT switch saturation, MOSFET low-side switch, op-amp inverting/non-inverting gain, 555 astable frequency (≤ 5 %).
- Optional dev-only cross-check against ngspice for the same netlists.

---

## 7. Microcontrollers

### 7.1 Board abstraction
A board is a normal part (`.part.json`) whose model kind is `mcu`. The definition declares the core (`avr-atmega328p`, `rp2040`, `scripted`…), the pin ↔ port/peripheral map, on-board parts (regulator, LED on D13, USB power) and electrical limits. Peripherals to bridge: GPIO, ADC (reads real node voltage), PWM/timers, UART (→ Serial Monitor), I²C, SPI, external interrupts, EEPROM.

### 7.2 Firmware workflow
- Editor tab with `sketch.ino` (+ extra files), board selector, **Build**, **Upload file**, **Run/Stop/Reset**.
- Build path A: local build service (`arduino-cli compile` → hex/uf2 returned to the page). Library manager: a `libraries.txt` list installed by the service.
- Build path B: user uploads a compiled binary.
- Serial Monitor (input + output, baud autodetect), Serial Plotter (P1).

### 7.3 ESP32 — staged
1. **P0 – electrical board model:** ESP32 DevKit as a part with accurate pin capabilities and limits (3.3 V logic, input-only pins, strapping pins, ADC channels, per-pin and total current). Fully covered by ERC. Pins drivable from a **pin panel** (mode, level, PWM duty, ADC readout) for wiring validation without firmware.
2. **P0 – scripted mode:** a JavaScript "sketch" with an Arduino-like API (`pinMode`, `digitalWrite`, `analogRead`, `ledcWrite`, `delay`, `Serial.print`, `Wire`, `SPI`) running in the sandbox. Clearly labelled *"Scripted mode — not real firmware"*. Available for every board.
3. **P2 – real firmware:** investigate QEMU-based emulation behind the local service. Research first, report options and cost to the owner before building.

---

## 8. Part package format (`.part.json`) — CONTRACT

One self-contained UTF-8 JSON file per part. No external assets. SI base units everywhere (V, A, Ω, F, H, s, W, Hz, °C). Geometry in millimetres; pins intended for breadboards sit on a 2.54 mm grid.

### 8.1 Top-level structure
```jsonc
{
  "schemaVersion": "1.0",
  "id": "led-5mm-red",                 // globally unique, kebab-case, stable forever
  "version": "1.0.0",                  // semver of this definition
  "meta": {
    "name": "LED 5 mm Red",
    "manufacturer": "Generic",
    "mpn": "",                         // exact manufacturer part number when known
    "category": "optoelectronics",     // fixed enum, see 8.7
    "tags": ["led", "indicator"],
    "description": "Standard 5 mm red LED, 2.0 V / 20 mA.",
    "datasheetUrl": "",
    "author": "",
    "notes": "Assumptions made where the datasheet is silent."
  },
  "properties": [ /* user-editable per-instance parameters, 8.2 */ ],
  "controls":   [ /* run-time interactive inputs, 8.3 */ ],
  "pins":       [ /* 8.4 */ ],
  "internalConnections": [ ["GND1","GND2"] ],   // pin groups that are the same node
  "visual":     { /* 8.5 */ },
  "model":      { /* 8.6 */ },
  "rules":      [ /* part-specific checks, section 10.3 */ ],
  "damage":     { /* section 11 */ },
  "selfTests":  [ /* 8.8 */ ]
}
```

### 8.2 `properties`
`{ id, label, type: "number"|"enum"|"boolean"|"string", default, min?, max?, unit?, options? }`
Referenced in expressions as `prop.<id>` (e.g. resistor `prop.resistance`).

### 8.3 `controls`
`{ id, label, type: "slider"|"toggle"|"momentary"|"knob"|"select", min?, max?, step?, unit?, default, attachTo?: "<svg selector>" }`
Run-time inputs (button press, pot angle, sensor reading such as temperature or distance). Referenced as `ctl.<id>`.

### 8.4 `pins`
```jsonc
{
  "id": "VCC",                         // unique within the part, used everywhere
  "name": "VCC",
  "number": "1",                       // package pin number/label
  "type": "power_in",                  // enum below
  "position": { "x": 0, "y": 0 },      // mm, relative to the visual origin
  "limits":  { "vMin": -0.3, "vMax": 6.0, "iMaxSource": 0, "iMaxSink": 0 },   // absolute maximum ratings
  "operating": { "vMin": 3.0, "vMax": 5.5 },                                   // recommended range
  "logic":   { "family": "CMOS", "vil": 0.3, "vih": 0.7, "relativeTo": "VCC", "vol": 0.4, "voh": 2.4, "rOut": 25, "tolerant5V": false },
  "functions": ["GPIO", "ADC", "PWM", "I2C_SDA"],
  "required": true,                    // must be connected for the part to work
  "polarity": "positive"               // optional: "positive" | "negative" for polarised parts
}
```
`type` enum (drives the generic ERC matrix): `power_in`, `power_out`, `ground`, `input`, `output`, `bidirectional`, `tri_state`, `open_drain`, `open_source`, `analog_in`, `analog_out`, `passive`, `no_connect`.

### 8.5 `visual`
```jsonc
{
  "widthMm": 5.0, "heightMm": 8.6,
  "svg": "<svg viewBox='0 0 50 86' xmlns='http://www.w3.org/2000/svg'>…</svg>",
  "placement": { "breadboard": true, "freeStanding": true, "rotatable": true },
  "bindings": [
    { "selector": "#glow", "attr": "opacity", "expr": "clamp(I('A') / 0.02, 0, 1)" },
    { "selector": "#shaft", "attr": "transform", "expr": "rotate(state.angle)" }
  ],
  "display": { "widthPx": 128, "heightPx": 64, "selector": "#screen" }   // optional framebuffer target
}
```
SVG rules: no scripts, no external references, no `foreignObject`; sanitise on import and reject anything else. Element `id`s are scoped per instance at render time.

### 8.6 `model`
`kind` is one of `subcircuit`, `behavioral`, `hybrid`, `mcu`, `breadboard`, `instrument`.

**`subcircuit`** — netlist of primitive elements between pins and named internal nodes:
```jsonc
{
  "kind": "subcircuit",
  "elements": [
    { "type": "diode", "nodes": ["A", "K"], "params": { "is": 1e-18, "n": 1.9, "rs": 5 } },
    { "type": "resistor", "nodes": ["n1", "GND"], "params": { "r": "prop.resistance" } }
  ]
}
```
Element types = the primitives of 6.2. Any numeric param may be an expression string (8.9).

**`behavioral`** — a script (section 9) that reads and drives pins:
```jsonc
{ "kind": "behavioral", "language": "js", "source": "export default { init(ctx){…}, onPinChange(ctx, pin){…} }" }
```

**`hybrid`** — `elements` + `source` together (e.g. a servo: motor load on the supply pins as a subcircuit, PWM decoding in script).

**`mcu`** — `{ "kind": "mcu", "core": "avr-atmega328p", "clockHz": 16000000, "pinMap": { "D13": "PB5", … }, "onBoard": { "elements": […] } }`.

### 8.7 `meta.category` enum
`power`, `passive`, `semiconductor`, `optoelectronics`, `switches-input`, `sensors`, `actuators`, `displays`, `ics-logic`, `ics-analog`, `microcontrollers`, `modules`, `connectors`, `instruments`, `breadboards`.

### 8.8 `selfTests`
Small circuits shipped inside the part so every part proves itself on import and in CI:
```jsonc
{
  "name": "20 mA at 5 V with 150 Ω",
  "circuit": {
    "parts": [ { "ref": "V1", "primitive": "vsource", "params": { "v": 5 } },
               { "ref": "R1", "primitive": "resistor", "params": { "r": 150 } },
               { "ref": "DUT", "self": true } ],
    "nets": [ ["V1.+", "R1.1"], ["R1.2", "DUT.A"], ["DUT.K", "V1.-"] ]
  },
  "controls": {}, "runFor": 0.01,
  "expect": [ { "expr": "I('DUT.A')", "min": 0.017, "max": 0.022 },
              { "issue": "LED-OVERCURRENT", "present": false } ]
}
```

### 8.9 Expression language
A small, safe expression evaluator (own parser — **never** `eval`/`Function`). Used in element params, visual bindings, rules and self-tests.
- Literals, `+ - * / %`, comparisons, `&& || !`, ternary, parentheses.
- Namespaces: `prop.*`, `ctl.*`, `state.*`.
- Functions: `V('pin')`, `V('pinA','pinB')`, `I('pin')` (current into the pin), `P()` (total dissipated power), `connected('pin')`, `floating('pin')`, `driven('pin')`, `netHasType('pin','power_out')`, `t()` (sim time), `min max abs clamp sqrt exp log pow`, `avg(expr, seconds)`, `rms(expr, seconds)`.

### 8.10 Validation on load
JSON Schema (`packages/parts/schema/part.schema.json`, draft 2020-12) + semantic checks: unique pin ids, every pin referenced by the model exists, all expressions parse, SVG sanitised, selectors resolve, self-tests pass. Errors must be precise (`pins[3].limits.vMax: expected number`).

---

## 9. Behavior script API

Scripts run inside a dedicated sandbox Worker: no DOM, no network (`fetch`, `XMLHttpRequest`, `WebSocket`, `importScripts` removed), no timers except simulation timers, CPU budget per callback (terminate + raise issue `PART-SCRIPT-TIMEOUT` on overrun). No `Date.now()` / `Math.random()` — use `ctx.time` and `ctx.random()`.

```ts
export default {
  init(ctx) {},                         // once per run
  onPinChange(ctx, pinId) {},           // digital edge or analog threshold crossing on a watched pin
  onControl(ctx, controlId, value) {},  // user moved a slider / pressed a button
  tick(ctx, dt) {},                     // optional periodic callback; period set via ctx.setTickPeriod(seconds)
  onReset(ctx) {}
}
```

`ctx` surface:
- `ctx.pin(id)` → `{ voltage, read(), mode(m), write(level), writeAnalog(volts), pull('up'|'down'|'none'), watch(opts) }` where `m ∈ 'input' | 'output' | 'open_drain' | 'analog' | 'hi_z'`.
- `ctx.prop`, `ctx.ctl`, `ctx.state` (plain serialisable object; exposed to expressions and visual bindings as `state.*`).
- `ctx.time` (seconds), `ctx.after(seconds, fn)`, `ctx.setTickPeriod(seconds)`, `ctx.random()`.
- Protocol helpers: `ctx.i2c.device(address, { onWrite, onRead })`, `ctx.spi.device({ cs, onTransfer })`, `ctx.uart({ rx, tx, baud, onByte })`, `ctx.onewire(pin, handlers)`, `ctx.pwm(pin).duty / .frequency`.
- Outputs: `ctx.display.buffer` (RGBA `Uint8ClampedArray`) + `ctx.display.flush()`, `ctx.audio.tone(freq, volume)`, `ctx.log(...)`, `ctx.raise(issue)` to emit a custom issue.

---

## 10. Electrical rule check ("logic") — core differentiator

Two engines feeding one **Problems** panel.

### 10.1 Issue object
```ts
{ id, ruleId, severity: 'error' | 'warning' | 'info', phase: 'static' | 'runtime',
  title, explanation, suggestion, measured?: { quantity, value, limit, unit },
  targets: { pins: PinRef[], nets: NetId[], parts: InstanceId[] }, datasheetRef? }
```
Every message states **what** is wrong, **where**, **why it matters** and **how to fix it**, with real numbers. Example: *"GPIO 5 is sourcing 62 mA into LED1. The ESP32 pin limit is 40 mA (absolute max). Add a series resistor of at least 68 Ω, or drive the LED through a transistor."*

### 10.2 Static rules (run on every edit, no simulation needed)
| Rule ID | Check |
|---|---|
| `NET-SHORT-SUPPLY` | A `power_out` net tied directly to ground or to another `power_out` of a different voltage. |
| `NET-OUTPUT-CONTENTION` | Two push-pull `output` pins on one net. |
| `NET-PINTYPE-CONFLICT` | Generic pin-type compatibility matrix (KiCad-style: ok / warning / error for every type pair). |
| `PIN-OVERVOLTAGE-STATIC` | Net's known supply voltage exceeds a connected pin's `limits.vMax` (e.g. 5 V rail on a 3.3 V part). |
| `PIN-UNDERVOLTAGE-SUPPLY` | Supply net below a `power_in` pin's `operating.vMin`. |
| `LOGIC-LEVEL-MISMATCH` | Output `voh` at its supply exceeds the input's limit and input is not 5 V tolerant; or `voh` below the input's `vih`. |
| `PIN-REQUIRED-UNCONNECTED` | `required` pin left open (missing VCC/GND, etc.). |
| `PIN-INPUT-FLOATING` | Digital input with no driver and no pull. |
| `PART-REVERSED` | Polarised part (LED, diode, electrolytic, IC supply) wired backwards with respect to known rails. |
| `PART-SELF-SHORTED` | All/both pins of a part on the same net (e.g. LED legs in one breadboard row, button rotated wrong). |
| `LED-NO-SERIES-RESISTANCE` | Diode-like load directly between a low-impedance source and return path. |
| `GND-NOT-COMMON` | Two powered sub-circuits exchange signals without a shared reference. |
| `BUS-MISSING-PULLUP` | Open-drain bus (I²C, 1-Wire) without pull-up resistance. |
| `LOAD-ON-GPIO` | Inductive or high-current part (motor, relay coil, solenoid, servo supply) driven directly from a logic pin. |
| `INDUCTIVE-NO-FLYBACK` | Switched inductive load without a flyback path. |
| `MCU-PIN-CAPABILITY` | Pin used for a function it lacks (input-only pin as output, analog read on a non-ADC pin, strapping pin loaded at boot). |
| `NET-ISLAND` | Part or sub-circuit not connected to anything powered. |
| `WIRE-DANGLING` | Wire with a free end. |

Static issues appear immediately as badges on the canvas (pin/wire highlight + tooltip) and in the Problems panel. Clicking an issue zooms to it.

### 10.3 Part-specific rules (declared in the part file)
```jsonc
{
  "id": "LED-OVERCURRENT",
  "severity": "error",
  "phase": "runtime",
  "when": "avg(I('A'), 0.05) > 0.03",
  "title": "LED current too high",
  "explanation": "The LED is carrying {value} (limit {limit}). It will overheat and fail.",
  "suggestion": "Increase the series resistor.",
  "measure": { "expr": "avg(I('A'), 0.05)", "limit": 0.03, "unit": "A" },
  "effect": { "damage": "burn", "afterSeconds": 0.5 }
}
```
`phase: "static"` rules may only use topology functions (`connected`, `floating`, `netHasType`, …).

### 10.4 Runtime rules (generic, driven by pin/part ratings)
`PIN-OVERVOLTAGE`, `PIN-NEGATIVE-VOLTAGE`, `PIN-OVERCURRENT` (source/sink), `PART-OVERPOWER` (dissipation vs rating), `SUPPLY-OVERLOAD` (current limit hit, regulator budget exceeded, MCU total-current budget), `CAP-OVERVOLTAGE`, `CAP-REVERSE`, `LOGIC-UNDEFINED-LEVEL` (input held in the forbidden band), `BUS-CONTENTION-RUNTIME`, `SOLVER-NOT-CONVERGING`.
Use sustain windows (`avg`/`rms` over tens of ms) so switching spikes do not spam.

### 10.5 Run gating
Pressing **Run** with static *errors* shows a summary dialog: **Fix first** / **Run anyway**. Running anyway is legitimate — seeing the part burn is part of learning.

### 10.6 Rule engine tests
One minimal failing circuit and one passing circuit per rule ID, in `core` tests. A rule without both tests is not done.

---

## 11. Damage model

- Per-instance `damageState`: `ok → stressed → destroyed`. `stressed` = over operating range but under absolute max (warning, visual hint). `destroyed` = absolute max exceeded for longer than the rule's `afterSeconds`.
- `damage` block in the part file defines failure modes and their electrical result: `{ "burn": { "becomes": "open" | "short" | { "elements": [...] }, "visual": { "selector": "#body", "class": "burned" } } }`.
- Effects: smoke/charred visual, entry in Problems panel with the cause, electrical behavior switches to the failed model (topology change at runtime).
- **Reset simulation** restores all parts. Setting: *Realistic damage* on/off (off = warnings only).

---

## 12. Editor UX

- Layout: left = part library (search, categories, *Custom* badge); centre = canvas; right = inspector (properties, controls, pin table with live V/I); bottom = Problems / Serial Monitor / Code / Scope tabs.
- Canvas: pan, zoom, grid snap (2.54 mm), rotate (R), duplicate, multi-select, copy/paste, delete, undo/redo (unbounded within session).
- Breadboards (full, half, mini) with correct strip connectivity and split power rails; parts snap into holes; hovering a hole highlights its whole strip.
- Wiring: click pin → click pin; auto colour by net role (red supply, black ground, others cycle), manual colour, bend points, drag to re-route. Hover a pin: name, functions, net, live voltage. Hover a wire: net name, live voltage/current.
- Parts can also be used free-standing (no breadboard), like Wokwi.
- Overlays while running: **Voltage** (wire colour scale), **Current** (animated flow, speed ∝ current), **Logic** (P1).
- Keyboard-first where sensible; all actions reachable by mouse.
- Example gallery: at least 10 ready projects (blink, button + LED, voltage divider + ADC, RC filter on scope, transistor motor driver, 555 astable, shift-register LED bar, I²C sensor read, servo sweep, "what's wrong with this circuit?" ERC demo).

---

## 13. Instruments

All instruments are parts (`model.kind: "instrument"`), wired like anything else.
- **Bench power supply:** adjustable voltage, current limit (CC/CV), live V/I readout, output on/off.
- **Batteries / USB 5 V / wall adapter** with internal resistance.
- **Signal generator:** sine/square/triangle/PWM, frequency, amplitude, offset, duty.
- **Multimeter:** V DC/AC, A (in series, with burden resistance), Ω, continuity, diode test.
- **Oscilloscope:** 2–4 channels, time base, V/div, trigger (edge, level, mode), cursors, measurements (freq, Vpp, Vrms, duty), pause, CSV/PNG export.
- **Logic analyzer (P1):** 8 channels, protocol decode for UART/I²C/SPI.
- **Probes:** click any net for a quick voltage reading without placing a meter.

---

## 14. Built-in library

All built-ins are `.part.json` files in `packages/parts/library/` — same loader, same schema, each with self-tests. If a built-in cannot be expressed in the format, fix the format.

**P0:** breadboards (full/half/mini); wires/jumpers; resistor; potentiometer; ceramic & electrolytic capacitor; inductor; LED (red/green/yellow/blue/white); RGB LED (CA/CC); 1N4148; 1N4007; zener; push button; slide switch; 2N2222 / BC547 (NPN); BC557 (PNP); 2N7000 & IRLZ44N (N-MOSFET); active & passive buzzer; DC motor; SG90 servo; 5 V relay module; LM7805; AMS1117-3.3; NE555; LM358; 74HC595; photoresistor; NTC thermistor; DHT22; HC-SR04; SSD1306 OLED (I²C); 16×2 LCD (HD44780, parallel + I²C backpack); Arduino Uno R3; Arduino Nano; ESP32 DevKit V1; all instruments of section 13.

**P1:** Arduino Mega; Raspberry Pi Pico; 74HC logic gates, counters, flip-flops; 4017/4026; 7-segment + MAX7219; WS2812 strip/ring; 4×4 keypad; rotary encoder; PIR; MPU6050; DS18B20; stepper + A4988; L298N; I²C EEPROM; SD card (SPI); speaker; logic analyzer.

---

## 15. Adding a custom part (user workflow)

1. Library panel → **Import part** (or drag a `.part.json` onto the window). Multi-file drop supported.
2. Validate (8.10). On failure: readable error list, nothing imported.
3. Preview card: rendered SVG, pin table (name, type, limits), ratings, rule list, self-test results, and a notice if the part contains script code.
4. **Add to library** → stored in IndexedDB, appears under its category with a *Custom* badge, usable immediately.
5. Same `id`, higher `version` → *Replace / Keep both / Cancel*. Existing projects keep working (definitions are embedded in the project file).
6. Manage: export, duplicate, delete, "export all custom parts" (zip).
7. Additionally, any `.part.json` committed to `public/parts/` is auto-loaded at startup (for parts the owner wants permanently in the repo).

CLI equivalent: `npm run part -- validate <file>`, `test <file>`, `preview <file>`.

---

## 16. Project file

`.circuit.json`: the `Project` object of 5.1, with every non-built-in part definition embedded so the file opens anywhere. Autosave to IndexedDB, explicit **Save as file** / **Open file**, schema version + migration functions from day one.

---

## 17. Quality bar

- TypeScript strict, ESLint + Prettier, no `any` in `core`/`parts` public APIs.
- Unit tests for solver, digital kernel, expression parser, rule engine, part loader; Playwright smoke tests for the main flows (place → wire → run → see issue → import part).
- CI (GitHub Actions): lint, typecheck, tests, validate + self-test every library part, build.
- Errors in a part script or a bad part file can never crash the app or the simulation worker.
- `README.md` with one-command start (`npm install && npm run dev`) and build-service instructions.

---

## 18. Milestones

Each ends with: tests green, `docs/progress/M<n>.md`, commit + push, review request in Hebrew.

| # | Scope | Acceptance |
|---|---|---|
| **M0** | Repo scaffold, monorepo, CI, lint, test harness, empty app shell. | CI green; `npm run dev` opens the shell. |
| **M1** | `core`: netlist, MNA solver, primitives, transient, headless API. | All golden tests of 6.6 pass. |
| **M2** | `parts`: schema, loader, expression language, sandbox, `part-cli`; first 15 library parts with self-tests. | CLI validates and self-tests every part; a bad file yields precise errors. |
| **M3** | Editor: canvas, breadboard, placing, wiring, inspector, save/load, undo/redo. | Build LED + resistor + battery on a breadboard, save, reload. |
| **M4** | Run loop in Worker, interactive controls, visual bindings, voltage/current overlays, probes. | LED brightness follows a pot in real time; button toggles a transistor-driven motor. |
| **M5** | ERC: all static rules, generic runtime rules, part rules, Problems panel, damage model, run gating. | Every rule ID has failing + passing tests; LED without resistor burns with a correct explanation. |
| **M6** | Instruments: bench supply, signal generator, multimeter, oscilloscope. | RC low-pass cutoff measured on the scope within 3 %. |
| **M7** | Custom part import UI (section 15) + `docs/COMPONENT_FORMAT.md` + authoring kit (section 19). | A part authored only from the guide imports and works without code changes. |
| **M8** | Digital kernel + mixed-signal bridge, protocol helpers, 555, 74HC595, DHT22, HC-SR04, SSD1306, LCD. | Protocol parts pass self-tests driven by a scripted test master. |
| **M9** | MCU: avr8js Uno/Nano, code editor, hex upload, local build service, Serial Monitor; scripted mode for all boards; ESP32 board model. | Blink, button-debounce, analogRead-pot, I²C OLED and servo-sweep sketches run correctly; ESP32 wiring mistakes are flagged. |
| **M10** | Remaining P0 parts, example gallery, polish, performance pass, deploy to GitHub Pages. | Performance targets of 6.5 met; 10 examples load and run. |
| **M11+** | P1 items (Pico, Mega, logic analyzer, audio, more parts), then P2 (3D view, ESP32 real firmware research). | Per item. |

---

## 19. Authoring kit (deliverable of M7)

Parts will be authored outside this repo by an LLM that sees only a datasheet/product page and the guide. Therefore produce:

1. `docs/COMPONENT_FORMAT.md` — complete, self-contained reference: every field, enum, unit, expression function, behavior API method, rule fields, damage fields, SVG constraints, common mistakes. Must be sufficient **without access to the code**.
2. `packages/parts/schema/part.schema.json` — the machine-readable schema.
3. `docs/part-examples/` — five fully commented reference parts spanning the model kinds: passive (resistor), nonlinear (LED), regulator (subcircuit), sensor with control + protocol (DHT22, behavioral), actuator (servo, hybrid), plus one board (`mcu`).
4. `docs/PART_AUTHORING_CHECKLIST.md` — datasheet → file procedure: pinout, absolute maximum ratings → `limits`, recommended operating conditions → `operating`, logic thresholds, typical application circuit → rules and self-tests, what to do when a value is missing (state the assumption in `meta.notes`, choose the conservative value).
5. Keep 1–4 in sync with the code: a CI test parses the examples in the guide and validates them.

---

## 20. Assumptions and open questions

Proceed with the defaults; raise these with the owner at the first review.

1. **2D first.** Realistic 2D breadboard view for v1; CRUMB-style 3D is P2. Default: keep rendering behind an interface so a 3D view can be added.
2. **ESP32 firmware.** Real ESP32 firmware emulation is not in v1 (section 7.3). Default: electrical model + scripted mode.
3. **Building firmware** requires the local build service or a pre-compiled file. Default: both paths.
4. **Hosting.** Default: runs locally and deploys as a static site to GitHub Pages.
5. **Product name and visual identity.** Default: working title, neutral dark/light theme.
