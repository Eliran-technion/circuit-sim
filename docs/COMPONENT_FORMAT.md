# Part file format — the complete guide

This document is everything needed to write a part for Circuit Sim: an electronic component,
a module, an instrument or a board, as one `.part.json` file. It is self-contained: you do not
need the source code. Read it once from top to bottom, then use it as a reference.

- **Format version:** `schemaVersion` `"1.4"` (files written as `"1.0"` to `"1.3"` still load).
- **Machine-readable schema:** `packages/parts/schema/part.schema.json` (JSON Schema, draft 2020-12).
- **Reference parts, fully commented:** `docs/part-examples/`.
- **Procedure from a datasheet to a file:** `docs/PART_AUTHORING_CHECKLIST.md`.

Contents:

1. [How a part works](#1-how-a-part-works)
2. [A complete small part](#2-a-complete-small-part)
3. [Units and conventions](#3-units-and-conventions)
4. [Top level](#4-top-level)
5. [`meta`](#5-meta)
6. [`properties`](#6-properties)
7. [`controls`](#7-controls)
8. [`pins`](#8-pins)
9. [`internalConnections`](#9-internalconnections)
10. [`visual`: the drawing](#10-visual-the-drawing)
11. [`visual.model3d`: the 3D model](#11-visualmodel3d-the-3d-model)
12. [`model`: how the part behaves](#12-model-how-the-part-behaves)
13. [Primitive elements](#13-primitive-elements)
14. [The expression language](#14-the-expression-language)
15. [`rules`](#15-rules)
16. [`damage`](#16-damage)
17. [`selfTests`](#17-selftests)
18. [Behavior scripts](#18-behavior-scripts)
19. [What the app checks without your help](#19-what-the-app-checks-without-your-help)
20. [Validation: what makes a file load](#20-validation-what-makes-a-file-load)
21. [Common mistakes](#21-common-mistakes)
22. [Checking your file](#22-checking-your-file)

---

## 1. How a part works

A part file describes one kind of part. When the user puts it on the bench, the app makes an
**instance** of it (named `R1`, `LED2`, `U3`, …) and:

- draws it from `visual.svg` (2D) and `visual.model3d` (3D), at the size `visual.widthMm` ×
  `visual.heightMm`, with its pins where `pins[].position` says;
- builds its electrical behaviour from `model`: usually a small circuit of **primitive
  elements** (resistors, sources, diodes, transistors, …) between its pins and internal nodes,
  solved together with the rest of the circuit;
- checks it: generic checks driven by what the pins declare (`type`, `limits`, `operating`,
  `logic`, …), plus the part's own `rules`;
- lets the user change its `properties` (in the inspector) and operate its `controls` (on the
  bench and in the inspector) while the circuit runs;
- animates the drawing with `visual.bindings` (an LED glows with its current, a knob turns).

Everything numeric shown to the user comes from the simulation. A part file never contains
"display values": it contains a model, and the app computes the rest.

When the file is imported, the app validates it (section 20) and runs its `selfTests`
(section 17). A part whose self-tests fail is not imported.

## 2. A complete small part

A Schottky diode, complete and valid. Every part in this guide marked `json part` is loaded
and self-tested by the app's test suite, so it is guaranteed to work.

```json part
{
  "schemaVersion": "1.4",
  "id": "guide-diode-1n5819",
  "version": "1.0.0",
  "meta": {
    "name": "1N5819 Schottky diode",
    "manufacturer": "Generic",
    "mpn": "1N5819",
    "category": "semiconductor",
    "tags": ["diode", "schottky", "do-41"],
    "description": "40 V, 1 A Schottky rectifier: about 0.3 V at 10 mA and 0.5 V at 1 A.",
    "notes": "Saturation current and emission coefficient fitted to the typical forward curve (0.29 V at 10 mA, 0.53 V at 1 A, inside the datasheet maximum of 0.6 V). Reverse leakage is not modelled beyond the junction's own."
  },
  "pins": [
    {
      "id": "A",
      "name": "Anode",
      "number": "1",
      "type": "passive",
      "position": { "x": 0.6, "y": 1.25 },
      "required": true,
      "polarity": "positive"
    },
    {
      "id": "K",
      "name": "Cathode",
      "number": "2",
      "type": "passive",
      "position": { "x": 10.76, "y": 1.25 },
      "required": true,
      "polarity": "negative"
    }
  ],
  "visual": {
    "widthMm": 11.36,
    "heightMm": 2.5,
    "svg": "<svg viewBox='0 0 113.6 25' xmlns='http://www.w3.org/2000/svg'><path d='M6 12.5 H107.6' stroke='#b0b4b8' stroke-width='5'/><rect id='body' x='32' y='2' width='49.6' height='21' rx='4' fill='#1b1b1b'/><rect x='70' y='2' width='7' height='21' fill='#c0c4c8'/></svg>",
    "placement": { "breadboard": true, "freeStanding": true, "rotatable": true }
  },
  "model": {
    "kind": "subcircuit",
    "elements": [
      {
        "id": "d",
        "type": "diode",
        "nodes": ["A", "K"],
        "params": { "is": 1e-5, "n": 1.6, "rs": 0.05, "bv": 40 }
      }
    ]
  },
  "rules": [
    {
      "id": "DIODE-OVERCURRENT",
      "severity": "error",
      "phase": "runtime",
      "when": "avg(I('A'), 1) > 1",
      "title": "Diode current too high",
      "explanation": "The diode is carrying {value} on average (limit {limit}). It overheats.",
      "suggestion": "Limit the current, or use a diode rated for more.",
      "measure": { "expr": "avg(I('A'), 1)", "limit": 1, "unit": "A" }
    }
  ],
  "selfTests": [
    {
      "name": "About 0.3 V at 10 mA",
      "circuit": {
        "parts": [
          { "ref": "V1", "primitive": "vsource", "params": { "v": 5 } },
          { "ref": "R1", "primitive": "resistor", "params": { "r": 470 } },
          { "ref": "DUT", "self": true }
        ],
        "nets": [
          ["V1.+", "R1.1"],
          ["R1.2", "DUT.A"],
          ["DUT.K", "V1.-"]
        ]
      },
      "runFor": 0,
      "expect": [
        { "expr": "V('DUT.A', 'DUT.K')", "min": 0.25, "max": 0.36 },
        { "issue": "DIODE-OVERCURRENT", "present": false }
      ]
    },
    {
      "name": "Complains at 2 A",
      "circuit": {
        "parts": [
          { "ref": "V1", "primitive": "vsource", "params": { "v": 5 } },
          { "ref": "R1", "primitive": "resistor", "params": { "r": 2.3 } },
          { "ref": "DUT", "self": true }
        ],
        "nets": [
          ["V1.+", "R1.1"],
          ["R1.2", "DUT.A"],
          ["DUT.K", "V1.-"]
        ]
      },
      "runFor": 1.2,
      "expect": [{ "issue": "DIODE-OVERCURRENT", "present": true }]
    }
  ]
}
```

Read on for what each field means.

## 3. Units and conventions

- **SI base units, always:** volts (V), amperes (A), ohms (Ω), farads (F), henries (H),
  seconds (s), watts (W), hertz (Hz). Write `0.02` for 20 mA and `1e-6` for 1 µF. Never write
  `"20mA"` or `"1u"`.
- **Lengths** on the drawing and in 3D: **millimetres**.
- **Current direction:** a current "into a pin" (`I('A')`) is positive when it flows from the
  circuit into the part at that pin. A part that delivers current at a pin (a battery's `+`)
  has a negative current there.
- **Power** `P()` is the power the part dissipates: positive when it heats up, negative when it
  delivers energy (a source).
- **Identifiers** (property ids, control ids, solid ids, damage-mode names, readout names):
  letters, digits and underscores, not starting with a digit — `powerRating`, `on`, `burn`.
- **Part `id`:** kebab-case, lower case — `led-5mm-red`. It must never change once published:
  projects refer to parts by it.
- **Rule ids:** upper-case words joined by dashes — `LED-OVERCURRENT`.
- **Pin ids:** any text without spaces, dots or quotes — `VCC`, `D13`, `+`, `1L`.
- **Comments:** a part file is JSON. Comments (`// …` and `/* … */`) and a comma before a
  closing bracket are tolerated by the app and the command-line tool, so the commented
  examples load as they are; nothing else beyond JSON is.

## 4. Top level

| Field                 | Required | Type                   | Meaning                                                                      |
| --------------------- | -------- | ---------------------- | ---------------------------------------------------------------------------- |
| `schemaVersion`       | yes      | `"1.0"` … `"1.4"`      | Write `"1.4"`. Features added after 1.0 say which version they need.         |
| `id`                  | yes      | string, kebab-case     | Globally unique and stable for ever.                                         |
| `version`             | yes      | `"major.minor.patch"`  | The version of this definition. Raise it when you change the file.           |
| `meta`                | yes      | object                 | Name, category, description… (section 5).                                    |
| `properties`          | no       | array                  | Values the user can edit per instance (section 6).                           |
| `controls`            | no       | array                  | Things the user operates while it runs (section 7).                          |
| `pins`                | yes      | array, at least one    | The part's connections (section 8).                                          |
| `internalConnections` | no       | array of pin-id groups | Pins joined inside the part (section 9).                                     |
| `visual`              | yes      | object                 | Drawing, size, animation, 3D model (sections 10, 11).                        |
| `model`               | yes      | object                 | Electrical behaviour (section 12).                                           |
| `rules`               | no       | array                  | The part's own checks (section 15).                                          |
| `damage`              | no       | object                 | What the part becomes when destroyed (section 16).                           |
| `selfTests`           | no       | array                  | Small circuits that prove the part works (section 17). Strongly recommended. |

No other top-level field is allowed.

What each version added: **1.1** — `visual.model3d` (and inside it `drawingZ`, `pinHeights`,
motion bindings). **1.2** — instrument `readouts` and `traces`, the `supply` primitive,
expressions inside a source's `waveform`. **1.3** — the scripted test master of a self-test,
and `master.*` and `state.*` in self-test expectations (section 17). **1.4** — the `gbw` and
`slewRate` parameters of the `opamp` primitive (section 13).

## 5. `meta`

| Field          | Required | Meaning                                                                                 |
| -------------- | -------- | --------------------------------------------------------------------------------------- |
| `name`         | yes      | As shown to the user: `"LED 5 mm Red"`.                                                 |
| `category`     | yes      | One of the categories below. Decides where the part appears in the library.             |
| `manufacturer` | no       | `"Texas Instruments"`, or `"Generic"`.                                                  |
| `mpn`          | no       | Exact manufacturer part number when known: `"LM7805CT"`.                                |
| `tags`         | no       | Search words. Some tags also tell the checks what the part is (below).                  |
| `description`  | no       | One or two sentences for the library tooltip and the inspector.                         |
| `datasheetUrl` | no       | Empty, or an address starting with `http://` or `https://`.                             |
| `author`       | no       | Who wrote the file.                                                                     |
| `notes`        | no       | **Every assumption you made** where the datasheet was silent, and what is not modelled. |

**Categories:** `power`, `passive`, `semiconductor`, `optoelectronics`, `switches-input`,
`sensors`, `actuators`, `displays`, `ics-logic`, `ics-analog`, `microcontrollers`, `modules`,
`connectors`, `instruments`, `breadboards`.

**Tags the checks read** (lower case; others are free): `led` (the part lights up — the
"reversed LED" and "LED without resistor" checks apply), `motor`, `relay`, `solenoid`,
`servo`, `pump`, `heater`, `inductive` (a heavy or inductive load: "load on a logic pin" and
"switched coil without flyback diode" apply), `battery`, `transistor`.

## 6. `properties`

Values the user can change per instance in the inspector, read in expressions as `prop.<id>`.
They describe _what the part is_ (a resistance, a power rating, a colour). Changing one while
the circuit runs takes effect at once.

```jsonc
"properties": [
  { "id": "resistance", "label": "Resistance", "type": "number",
    "default": 1000, "min": 0.1, "max": 100000000, "unit": "Ω" },
  { "id": "powerRating", "label": "Power rating", "type": "number",
    "default": 0.25, "min": 0.05, "max": 5, "unit": "W" },
  { "id": "package", "label": "Package", "type": "enum",
    "default": "axial", "options": ["axial", "smd"] }
]
```

| Field        | Required     | Meaning                                                                           |
| ------------ | ------------ | --------------------------------------------------------------------------------- |
| `id`         | yes          | Identifier; unique among the properties.                                          |
| `label`      | yes          | Shown in the inspector.                                                           |
| `type`       | yes          | `number`, `enum`, `boolean` or `string`.                                          |
| `default`    | yes          | A value of that type; within `min`/`max`; one of `options` for an `enum`.         |
| `min`, `max` | for `number` | The allowed range; `max` must be greater than `min`.                              |
| `unit`       | no           | Shown next to the value: `V`, `A`, `Ω`, `F`, `H`, `s`, `W`, `Hz` get SI prefixes. |
| `options`    | for `enum`   | The allowed values. Only an `enum` has options.                                   |

Two property ids are read by the generic checks: **`powerRating`** (W) — the dissipation the
part is rated for — and **`voltageRating`** (V) — for a capacitor, the voltage it is rated for.
A part that has a rule of its own whose `measure.unit` is `"W"` (any rule id, such as
`RESISTOR-OVERPOWER`) is judged by that rule alone: the generic `PART-OVERPOWER` is then not
raised for it, so the user is not told twice.

## 7. `controls`

Things the user operates while the circuit runs — a knob, a button, a switch, a sensor reading
such as temperature or light — read in expressions as `ctl.<id>`. Operating a control is not
an edit of the project: undo does not go back over it.

```jsonc
"controls": [
  { "id": "position", "label": "Position", "type": "knob",
    "min": 0, "max": 1, "step": 0.01, "default": 0.5, "attachTo": "#knob" },
  { "id": "pressed", "label": "Pressed", "type": "momentary", "default": false,
    "attachTo": "#cap" },
  { "id": "lux", "label": "Light", "type": "slider",
    "min": 0, "max": 10000, "step": 1, "default": 300, "unit": "lx" }
]
```

| `type`      | Value         | Needs        | How it is operated                                                     |
| ----------- | ------------- | ------------ | ---------------------------------------------------------------------- |
| `slider`    | number        | `min`, `max` | A slider in the inspector; drag on the bench if `attachTo` is given.   |
| `knob`      | number        | `min`, `max` | Drag the attached element round on the bench, or the inspector slider. |
| `toggle`    | true/false    | —            | A click flips it.                                                      |
| `momentary` | true/false    | —            | True only while held down (pointer, or Space/Enter in the inspector).  |
| `select`    | one of a list | `options`    | A menu in the inspector.                                               |

`step` (> 0) rounds the value; `unit` is shown beside it. A slider is linear, and the
inspector also takes a typed value; for a quantity that spans decades (light from 0 to
100 000 lx) choose a range that covers what the part reacts to, and let the user type the rest.
A control the circuit or a self-test does not set has its `default`. **`attachTo`** is a selector of the
drawing (section 10) naming the element the user grabs on the bench — the knob, the button cap,
the slider. In 3D, a solid whose `id` equals the selected element's id is grabbed the same way.

## 8. `pins`

```jsonc
{
  "id": "VCC", // unique within the part
  "name": "VCC", // shown in tooltips and messages
  "number": "8", // package pin number or label (optional)
  "type": "power_in", // see the table below
  "position": { "x": 2.54, "y": 0 }, // mm from the top-left corner of the drawing
  "limits": { "vMin": -0.3, "vMax": 6.0, "iMaxSource": 0.04, "iMaxSink": 0.04 },
  "operating": { "vMin": 4.5, "vMax": 5.5 },
  "logic": {
    "family": "CMOS",
    "vil": 0.3,
    "vih": 0.7,
    "relativeTo": "VCC",
    "vol": 0.4,
    "voh": 4.4,
    "rOut": 25,
    "tolerant5V": false,
  },
  "functions": ["GPIO", "ADC", "PWM"],
  "required": true,
  "polarity": "positive",
}
```

### `type` — what the pin is, electrically

| Type            | Use for                                                                        |
| --------------- | ------------------------------------------------------------------------------ |
| `power_in`      | A supply input of an IC or module (VCC, VDD, VIN).                             |
| `power_out`     | A supply output: battery `+`, regulator `OUT`, a module's 3V3 pin.             |
| `ground`        | Ground / 0 V / `-` of a battery. A net with a ground pin is the 0 V reference. |
| `input`         | A logic input.                                                                 |
| `output`        | A push-pull logic output.                                                      |
| `bidirectional` | A pin that can be either (an MCU GPIO).                                        |
| `tri_state`     | An output that can let go (high impedance).                                    |
| `open_drain`    | Pulls low or lets go (I²C SDA/SCL, open-collector outputs).                    |
| `open_source`   | Pulls high or lets go.                                                         |
| `analog_in`     | An analogue input (ADC pin, comparator input, oscilloscope channel).           |
| `analog_out`    | An analogue output (a sensor's voltage output, a DAC).                         |
| `passive`       | Everything else: both ends of a resistor, an LED, a switch, a motor.           |
| `no_connect`    | Must be left unconnected (NC pins).                                            |

The type drives the pin-compatibility checks (two push-pull outputs on one net is an error,
a `no_connect` pin wired to anything is an error, …). When in doubt, `passive` is never wrong,
but it switches those checks off for the pin.

### `position`

Millimetres from the **top-left** corner of the drawing, x to the right, y down. It must lie
inside the drawing (a warning otherwise). A part that plugs into a breadboard has its pins on
the **2.54 mm grid** relative to one another (the holes are 2.54 mm apart): pin 1 at
`(0.6, 1.25)`, pin 2 at `(3.14, 1.25)`, `(5.68, 1.25)`, …

### `limits` — absolute maximum ratings

`vMin`, `vMax` (V, relative to the part's own ground pin), `iMaxSource` (A, current the pin can
deliver), `iMaxSink` (A, current it can take). From the datasheet's "Absolute Maximum Ratings"
table. Exceeding them while the circuit runs raises `PIN-OVERVOLTAGE`, `PIN-NEGATIVE-VOLTAGE`,
`PIN-OVERCURRENT`; wiring a known rail above `vMax` raises `PIN-OVERVOLTAGE-STATIC` before a
run. On a `power_out` pin, `iMaxSource` is the most the supply can deliver (`SUPPLY-OVERLOAD`).
A part with no ground pin (a resistor, a photoresistor) cannot express a voltage across itself
this way: write a rule for it instead, e.g. `"when": "abs(V('1', '2')) > 150"`.

### `operating` — recommended operating range

`vMin`, `vMax`, from "Recommended Operating Conditions". On a `power_in` pin, a supply below
`operating.vMin` raises `PIN-UNDERVOLTAGE-SUPPLY`. Must lie within `limits` when both are given.

### `logic` — logic levels

| Field        | Meaning                                                                                                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `family`     | Free text: `"CMOS"`, `"TTL"`, `"LVCMOS33"`.                                                                                                                                                         |
| `vil`, `vih` | Highest input voltage read as low, lowest read as high. Absolute volts — or, with `relativeTo`, **fractions** of the voltage of that pin (`0.3`, `0.7` of `VCC`). `vih` must be greater than `vil`. |
| `relativeTo` | The id of the pin that `vil`/`vih` are fractions of (usually the supply pin).                                                                                                                       |
| `vol`, `voh` | Guaranteed output low / high voltage, V.                                                                                                                                                            |
| `rOut`       | Output resistance, Ω.                                                                                                                                                                               |
| `tolerant5V` | `true` when the input survives 5 V although its own supply is lower.                                                                                                                                |

Used by `LOGIC-LEVEL-MISMATCH` (a 5 V output into a 3.3 V input that is not 5 V tolerant; an
output whose `voh` is below the input's `vih`) and `LOGIC-UNDEFINED-LEVEL` (an input held between
`vil` and `vih` for more than 50 ms).

### `functions`, `required`, `polarity`

- `functions`: what a microcontroller pin can do. The checks read `ADC` (analogue input
  possible), `INPUT_ONLY` (no output driver), `STRAPPING` (read at reset; must not be loaded
  hard). Others are free: `GPIO`, `PWM`, `I2C_SDA`, `I2C_SCL`, `SPI_MOSI`, `UART_TX`, …
- `required: true`: the part does not work with this pin unconnected (`PIN-REQUIRED-UNCONNECTED`).
  Set it on supply and ground pins of ICs and on both leads of two-lead parts.
- `polarity`: `"positive"` / `"negative"` on the two leads of a polarised part (LED, diode,
  electrolytic capacitor, battery). Used by `PART-REVERSED` and `CAP-REVERSE`.

## 9. `internalConnections`

Groups of pin ids that are the same electrical node inside the part, without any element in
between — the two legs on each side of a 4-pin tactile button, the strips of a breadboard:

```jsonc
"internalConnections": [["1L", "1R"], ["2L", "2R"]]
```

Every id must be a pin of the part. A part whose pins are all in one group is recognised as a
jumper (it is not reported as "shorted by its own wiring").

## 10. `visual`: the drawing

```jsonc
"visual": {
  "widthMm": 5.0,
  "heightMm": 8.6,
  "svg": "<svg viewBox='0 0 50 86' xmlns='http://www.w3.org/2000/svg'>…</svg>",
  "placement": { "breadboard": true, "freeStanding": true, "rotatable": true },
  "bindings": [
    { "selector": "#glow", "attr": "opacity", "expr": "clamp(I('A') / 0.02, 0, 1)" }
  ],
  "display": { "widthPx": 128, "heightPx": 64, "selector": "#screen" },
  "model3d": { … }                      // section 11
}
```

- **`widthMm`, `heightMm`**: the real size of the part seen from above. The drawing is scaled
  to exactly this.
- **`svg`**: a complete `<svg>` document as one string, with a `viewBox`. Use single quotes
  inside it so the JSON string needs no escaping. Draw at 10 units per millimetre
  (`viewBox='0 0 50 86'` for 5 × 8.6 mm) and everything lines up with the pin positions.
- **`placement`**: `breadboard` — it plugs into breadboard holes; `freeStanding` — it can be
  put on the bench and wired; `rotatable` — the user may turn it.
- **`display`**: for parts with a screen: its size in pixels and the element it is drawn into.
  The selector must pick exactly one `<rect>` with `x`, `y`, `width` and `height` as plain
  numbers and no `transform`. The picture the script draws (`ctx.display`, section 18) is
  stretched over that rectangle, each pixel a sharp square, so give the rectangle the aspect
  ratio of `widthPx` × `heightPx`. In 3D it lies on the top of the highest solid under the
  middle of the rectangle (the glass of the screen), or on the top of the part when there is
  none. While the circuit is not running, or once the part is destroyed, the rectangle shows
  what the drawing has there.

### SVG rules

Allowed elements: `svg`, `g`, `defs`, `symbol`, `use`, `title`, `desc`, `path`, `rect`,
`circle`, `ellipse`, `line`, `polyline`, `polygon`, `text`, `tspan`, `image`,
`linearGradient`, `radialGradient`, `stop`, `clipPath`, `mask`, `pattern`, `filter`,
`feGaussianBlur`, `feOffset`, `feMerge`, `feMergeNode`, `feColorMatrix`, `feComposite`,
`feFlood`, `feBlend`, `feDropShadow`.

Not allowed, and the file is refused: `<script>`, `<foreignObject>` or any other element;
`on…` event attributes; `javascript:` URLs; `href` to anything but `#id` inside the drawing
(an `<image>` may embed `data:image/png|jpeg|gif|webp;base64,…`); `url(…)` to anything but an
`#id`; `@import` in a style. At most 512 KB and 32 levels of nesting.

Element `id`s are made unique per instance by the app, so `#body` in your file is fine even
with ten instances on the bench.

### Selectors

Bindings, controls, damage visuals and displays name elements of the drawing with a small
selector: `#id`, `.class`, `tag`, or a combination such as `rect#body` or `g.lead`. Every
selector must match at least one element.

### `bindings` — animating the drawing

Each binding sets an attribute of the selected elements to the value of an expression,
thirty times a second while the circuit runs. While it is stopped, the expression is evaluated
with every voltage and current at 0 (the unpowered look) and the controls as they stand.

| `attr` example | Typical expression                                            |
| -------------- | ------------------------------------------------------------- |
| `opacity`      | `clamp(I('A') / 0.02, 0, 1) * 0.85` — an LED's glow           |
| `transform`    | `rotate(270 * ctl.position - 135, 49.5, 42)` — a knob         |
| `transform`    | `translate(ctl.on ? 21 : 0, 0)` — a slide switch              |
| `fill`         | `ctl.on ? '#57e389' : '#2b2f36'` — a lamp that changes colour |

Attributes starting with `on` and any `href` cannot be driven. Values are drawing units (not
mm) and the text the expression returns.

## 11. `visual.model3d`: the 3D model

The part as a few simple solids, for the 3D bench view (since 1.1). Without it the part is
shown as a flat block carrying its drawing.

**Frame:** x and y are the same millimetres as the drawing (x right, y down the drawing, i.e.
towards the viewer on the bench); **z points up** from the surface the part stands on. Pins are
at z = 0; leads that go into a breadboard go to negative z.

```jsonc
"model3d": {
  "solids": [
    { "id": "body", "shape": "cylinder", "center": [2.5, 4.3, 5], "radius": 2.5,
      "height": 6, "color": "#d32f2f", "material": "plastic", "opacity": 0.85 },
    { "shape": "tube", "path": [[1.68, 2.95, 2], [1.68, 2.95, -3]], "radius": 0.25,
      "color": "#b0b4b8", "material": "metal" }
  ],
  "drawingZ": 8.5,
  "pinHeights": { "+": 8.75 },
  "bindings": [
    { "solid": "body", "property": "emissive", "expr": "clamp(I('A') / 0.02, 0, 1)" }
  ]
}
```

### Solids

Every solid has `shape`, `color` (`"#rrggbb"`), and optionally `id`, `material` (`plastic`,
`metal`, `glass`, `ceramic`, `rubber`), `opacity` (0 to 1) and `rotate` (`[x, y, z]` degrees).

| `shape`     | Fields                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------- |
| `box`       | `center` `[x, y, z]`, `size` `[dx, dy, dz]`                                                        |
| `cylinder`  | `center`, `radius`, `height`, optional `radiusTop` (a cone), `axis` (`x`, `y` or `z`, default `z`) |
| `sphere`    | `center`, `radius`                                                                                 |
| `extrusion` | `outline` (at least three `[x, y]` points), `base` (z of the bottom), `height`                     |
| `tube`      | `path` (at least two `[x, y, z]` points), `radius` — leads and wires                               |

Solid `id`s must be unique. A solid whose `id` equals the id of the drawing element a control
is attached to is the handle of that control in 3D.

### `drawingZ`, `pinHeights`

- `drawingZ`: height at which the 2D drawing is laid flat, so its markings show in 3D (the top
  of a breadboard, the front of an instrument).
- `pinHeights`: for pins not at z = 0 — a battery's terminals half-way up its side, the sockets
  on top of an instrument: the height where a wire attaches, by pin id.

### Bindings in 3D

| `property`       | Value        | Effect                                                                                                                                                              |
| ---------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `emissive`       | 0 to 1       | Glows in its own colour.                                                                                                                                            |
| `opacity`        | 0 to 1       | See-through; invisible at 0.                                                                                                                                        |
| `visible`        | true / false | Shown or not.                                                                                                                                                       |
| `angle`          | degrees      | Turns about `axis` (default: a cylinder's axis, else z), through `about` `[x, y, z]` (default: the solid's centre). About z, positive is clockwise seen from above. |
| `dx`, `dy`, `dz` | millimetres  | Shifts the solid.                                                                                                                                                   |

## 12. `model`: how the part behaves

`model.kind` is one of:

| `kind`       | What it is                                                                                | Simulated |
| ------------ | ----------------------------------------------------------------------------------------- | --------- |
| `subcircuit` | A small circuit of primitive elements (section 13). Most parts.                           | yes       |
| `instrument` | An instrument: primitive elements plus what it measures.                                  | yes       |
| `behavioral` | A script that reads and drives pins (section 18). Sensors with a protocol, displays.      | yes       |
| `hybrid`     | Elements and a script together (a servo: motor load in elements, PWM decoding in script). | yes       |
| `mcu`        | A microcontroller board (below).                                                          | yes (M9)  |
| `breadboard` | A breadboard: only `internalConnections`.                                                 | —         |

A part whose kind this version of the app does not simulate still loads, can be placed and
wired, and is checked; it is reported as "not simulated" when the circuit runs.

### `subcircuit`

```jsonc
"model": {
  "kind": "subcircuit",
  "elements": [
    { "id": "cell", "type": "vsource",  "nodes": ["cell", "-"], "params": { "v": "prop.voltage" } },
    { "id": "ri",   "type": "resistor", "nodes": ["cell", "+"], "params": { "r": "prop.internalResistance" } }
  ]
}
```

- `nodes` are pin ids or names of **internal nodes**. An internal node must join at least two
  things (a name used once is reported as a probable typo). Node names follow the same rule as
  pin ids.
- `id` names the element in messages; optional, unique, an identifier.
- `params`: see section 13. A numeric or true/false parameter may be **a number, or an
  expression in quotes** that reads `prop.*`, `ctl.*` and `state.*` — `"prop.resistance"`,
  `"ctl.pressed"`, `"1000 + 9000 * ctl.position"`. It is evaluated again whenever a property or
  control changes; the circuit follows at once.
- Every pin should be used by some element, by `internalConnections`, or be `no_connect`
  (a warning otherwise).

### `instrument` (since 1.2 for `readouts`/`traces`)

```jsonc
"model": {
  "kind": "instrument",
  "instrument": "multimeter",
  "elements": [ { "type": "resistor", "nodes": ["V", "COM"], "params": { "r": 1e7 } } ],
  "readouts": { "vdc": "avg(V('V', 'COM'), 0.2)" },
  "traces": { "CH1": "V('CH1', 'GND')" }
}
```

- `instrument`: which panel the app shows. Known: `power-supply` (readouts `volts`, `amps`),
  `signal-generator`, `multimeter` (readouts `vdc`, `vac`, `adc`, `aac`, `ohms`, `vf`),
  `oscilloscope` (traces named after its channels). Another name gives a part without a panel.
- `elements`: how the instrument loads the circuit (a meter's input resistance, a shunt).
- `readouts`: name → expression, evaluated by the simulation and reported with every frame.
- `traces`: name → expression, sampled at every step of the simulation (an oscilloscope).
  Readout and trace expressions may use everything a binding may, except the visual functions.
- `language`, `source`: a script, as for `behavioral`.

### `behavioral` and `hybrid`

```jsonc
"model": { "kind": "behavioral", "language": "js", "source": "export default { init(ctx) { … } }" }
"model": { "kind": "hybrid", "elements": [ … ], "language": "js", "source": "export default { … }" }
```

The script is one JavaScript module as a string (section 18). In a `hybrid` part the elements
and the script share the pins: an element connected to `VCC` and the script reading `VCC` see
the same node. Element parameters may use `state.<key>`, so the script can change a load
(a display drawing more current while it is lit). A `behavioral` part has no elements, so it
draws no supply current; make it `hybrid` with a resistor across its supply when the current
matters.

### `mcu`

```jsonc
"model": {
  "kind": "mcu",
  "core": "avr-atmega328p",
  "clockHz": 16000000,
  "pinMap": { "D13": "PB5", "A0": "PC0", "5V": "VCC" },
  "onBoard": { "elements": [ … ] }
}
```

`core` names the processor (`avr-atmega328p`; `esp32` for ESP32 boards), `pinMap` maps board
pin ids to port bits or peripheral names, `onBoard.elements` are the board's own components
(regulator, power LED, the LED on D13 with its resistor).

What the app does with a board (since M9):

- **`avr-atmega328p`** runs a compiled program (`.hex`) on an emulated ATmega328P. `pinMap`
  values are port bits (`PB5`); a pin not in `pinMap` is not driven by the chip.
- **Every core**, `esp32` included, can run a JavaScript sketch in scripted mode, labelled as
  not real firmware. `pinMap` values there are only names; the sketch addresses the pins by the
  numbers printed on the board (`D13` is 13, `A0` is 14 on an Uno, `GPIO4`/`D4` is 4).
- A board with no program is driven from its **pin panel**. Pins with `INPUT_ONLY` in
  `functions` (or of type `input`) are offered as inputs only; pins with `ADC` show the
  converter's reading.
- `onBoard.elements` are solved with the circuit: a USB supply on the 5 V pin, the regulator,
  pull-ups on reset pins and the LEDs make the board as a real one is when it is plugged in.
  The board's `rules` measure it like any part, from its pins.

### `breadboard`

`{ "kind": "breadboard" }` — nothing else; its strips are `internalConnections`.

## 13. Primitive elements

The building blocks of `elements`. Node order matters.

| `type`      | Nodes (in order)                                                 | Parameters (required in **bold**)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resistor`  | the two ends                                                     | **`r`** Ω                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `capacitor` | positive, negative                                               | **`c`** F; `ic` initial voltage, V                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `inductor`  | the two ends                                                     | **`l`** H; `ic` initial current, A                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `vsource`   | positive, negative                                               | `v` V, **or** `waveform` (below). Default 0 V.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `isource`   | positive, negative (current flows from + to − inside the source) | `i` A, **or** `waveform`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `supply`    | positive, negative                                               | **`v`** V, **`ilimit`** A; `rout` Ω (default 0.01); `on` true/false. Holds `v` until the load asks for more than `ilimit`, then holds the current. Never sinks current. Since 1.2.                                                                                                                                                                                                                                                                                                                                            |
| `diode`     | anode, cathode                                                   | `is` saturation current A (1e-14); `n` emission coefficient (1); `rs` series Ω (0); `bv` reverse breakdown V (none); `ibv` current at `bv`, A (1e-3); `nbv` sharpness of the breakdown (1)                                                                                                                                                                                                                                                                                                                                    |
| `bjt`       | collector, base, emitter                                         | **`type`** `npn` or `pnp`; `is` (1e-14), `bf` forward β (100), `br` reverse β (1), `nf` (1), `nr` (1)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `mosfet`    | drain, gate, source                                              | **`type`** `nmos` or `pmos`; `vto` threshold V, positive for either type (2); `kp` A/V² (0.1); `lambda` 1/V (0); `bodyDiode`: `false`, or `{ "is": …, "n": … }`                                                                                                                                                                                                                                                                                                                                                               |
| `switch`    | the two contacts                                                 | `closed` true/false (false); `ron` Ω (0.01); `roff` Ω (1e9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `vcvs`      | output +, output −, control +, control −                         | **`gain`** — V(out) = gain × V(control)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `vccs`      | output +, output −, control +, control −                         | **`gm`** S — I(out) = gm × V(control)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `cccs`      | output +, output −, sense in, sense out                          | **`gain`** — I(out) = gain × current through the sense branch                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ccvs`      | output +, output −, sense in, sense out                          | **`r`** Ω — V(out) = r × current through the sense branch                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `opamp`     | in+, in−, out — or in+, in−, out, V+, V−                         | `gain` (1e5); `rout` Ω (0); `dropHigh`, `dropLow` V: how far from each rail the output saturates (0). With five nodes the output current is really drawn from the supply pins. Five nodes only, since 1.4: `gbw` Hz, the gain-bandwidth product, gives the amplifier its dominant pole, so the output moves in time; **give it to any op-amp or comparator that may have positive feedback** (Schmitt trigger, oscillator), which cannot be solved without it. `slewRate` V/s (needs `gbw`) limits how fast the output moves. |
| `driver`    | output, positive supply, ground                                  | `level` `high`, `low` or `hiz`; `rHigh`, `rLow` Ω (25) — a logic output stage                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `bsource`   | output +, output −                                               | **`mode`** `voltage` or `current`; **`expr`** an expression that may read node voltages `V('node')` and `t()`                                                                                                                                                                                                                                                                                                                                                                                                                 |

### A resistance that follows a control or a property

Most sensors that change resistance (light, temperature, force, position) are one `resistor`
whose `r` is an expression of a control. Keep it **finite and continuous over the whole range
of the control**: a parameter that comes out infinite or not a number is refused when it is
evaluated, and the control is put back. Add a conductance in parallel instead of dividing by a
quantity that can reach 0:

```jsonc
// R = R10 / (lux / 10)^gamma, in parallel with the dark resistance, so that 0 lx gives rDark.
{
  "type": "resistor",
  "nodes": ["1", "2"],
  "params": { "r": "1 / (pow(ctl.lux / 10, prop.gamma) / prop.r10 + 1 / prop.rDark)" },
}
```

### Waveforms (`vsource`, `isource`)

```jsonc
{ "type": "dc", "value": 5 }
{ "type": "sine", "amplitude": 1, "frequency": 50, "offset": 0, "phase": 0 }
{ "type": "square", "amplitude": 2.5, "frequency": 1000, "offset": 2.5, "duty": 0.5 }
{ "type": "triangle", "amplitude": 1, "frequency": 100 }
{ "type": "pwl", "points": [[0, 0], [0.001, 5], [0.002, 0]], "repeat": true }
```

`amplitude` is the peak (a sine of amplitude 1 swings from −1 to +1 around `offset`); `phase`
in radians; `duty` the fraction of the period at `offset + amplitude`. `pwl` points are
`[time, value]` with increasing times. Since 1.2 the numbers of a waveform may be expressions
of `prop.*` and `ctl.*`: `{ "type": "sine", "amplitude": "ctl.amplitude", "frequency": "ctl.frequency" }`.
Give `v` (or `i`) **or** `waveform`, not both.

### In self-test circuits

A self-test circuit (section 17) may use `ground` and the primitives with simple pin names:
`resistor`, `capacitor`, `inductor`, `switch` (pins `1`, `2`), `vsource`, `isource`, `supply`
(pins `+`, `-`), `diode` (`A`, `K`), `bjt` (`C`, `B`, `E`), `mosfet` (`D`, `G`, `S`). Their
parameters are plain values there, not expressions.

## 14. The expression language

Small, safe, and the same everywhere: element parameters, bindings, rules, self-tests,
instrument readouts. It is not JavaScript.

**Values:** numbers (`42`, `0.5`, `.5`, `1e-3`), strings in single or double quotes
(`'sine'`), `true`, `false`.

**Operators**, loosest first: `c ? a : b`; `||`; `&&`; `==` `!=`; `<` `<=` `>` `>=`; `+` `-`;
`*` `/` `%`; unary `-` `+` `!`; parentheses. Strings can only be compared with `==` / `!=`,
and only with strings.

**Arithmetic** is ordinary floating point: `1 / 0` is infinite, `0 / 0` and `sqrt(-1)` are not
a number, `log(0)` is minus infinity, `pow(0, 0.7)` is 0. An element parameter that comes out
infinite or not a number is an error; a comparison with not-a-number is false. Guard with
`max()` or a conductance in parallel (section 13).

**Names:** `prop.<id>`, `ctl.<id>`, `state.<key>` (set by a behavior script). Referring to a
property or control the part does not declare is an error.

**Functions:**

| Function                                                                              | Returns                                                                                   | Where            |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------- |
| `V('pin')`                                                                            | Voltage of a pin (or of an internal node used by two or more elements), V, against ground | electrical       |
| `V('a', 'b')`                                                                         | Voltage of `a` above `b`, V                                                               | electrical       |
| `I('pin')`                                                                            | Current into the part at a pin, A                                                         | electrical       |
| `P()`                                                                                 | Power the part dissipates, W                                                              | electrical       |
| `t()`                                                                                 | Simulation time, s                                                                        | time             |
| `avg(expr, seconds)`                                                                  | Average of `expr` over the last `seconds` of simulation time                              | window           |
| `rms(expr, seconds)`                                                                  | Root mean square of `expr` over the last `seconds`                                        | window           |
| `connected('pin')`                                                                    | true when something else is wired to the pin                                              | topology         |
| `floating('pin')`                                                                     | true when nothing else is                                                                 | topology         |
| `driven('pin')`                                                                       | true when an `output`, `power_out` or `ground` pin is on its net                          | topology         |
| `netHasType('pin', 'type')`                                                           | true when a pin of that type is on its net (the type in quotes, from section 8)           | topology         |
| `min(a, b, …)`, `max(a, b, …)`                                                        |                                                                                           | anywhere         |
| `abs(x)`, `sqrt(x)`, `exp(x)`, `log(x)` (natural), `pow(x, y)`, `clamp(x, low, high)` |                                                                                           | anywhere         |
| `rotate(angle[, cx, cy])`, `translate(x[, y])`, `scale(x[, y])`                       | The SVG transform as text                                                                 | 2D bindings only |

**What each place may use:**

| Place                                    | `prop` `ctl` `state` | V I P  | `t()` | avg rms | topology | visual |
| ---------------------------------------- | :------------------: | :----: | :---: | :-----: | :------: | :----: |
| Element parameters                       |         yes          |        |       |         |          |        |
| `bsource` `expr`                         |         yes          | V only |  yes  |         |          |        |
| 2D bindings                              |         yes          |  yes   |  yes  |   yes   |          |  yes   |
| 3D bindings, readouts, traces            |         yes          |  yes   |  yes  |   yes   |          |        |
| Runtime rules (`when`, `measure.expr`)   |         yes          |  yes   |  yes  |   yes   |   yes    |        |
| Static rules                             |     `prop` `ctl`     |        |       |         |   yes    |        |
| `measure.limit` written as an expression |     `prop` `ctl`     |        |       |         |          |        |
| Self-test `expect`                       | `prop` `ctl` `state` |  yes   |  yes  |   yes   |          |        |

In self-test expectations, pins are written `ref.pin`: `V('DUT.A', 'DUT.K')`, `I('R1.1')`,
and `P()` is the power of the part under test. Since 1.3 they may also read `state.<key>` (the
script state of the part under test) and `master.<key>` (that of the test master, section 17).

**Windows.** `avg` and `rms` look at the last `seconds` of simulation time. Before the run has
lasted that long, the time before the start counts as zero, so that a spike at power-up does
not look sustained. A rule about a value that is too _low_ must therefore wait for its window:
`t() > 0.1 && avg(V('VCC', 'GND'), 0.1) < 4.5`, or it fires at every start. Every window is
kept up to date at every step, even inside a branch that `&&`, `||` or `? :` skips at that
moment.

## 15. `rules`

A part's own checks. The app raises each as an issue in the Problems panel, with the measured
value and the limit, for as long as its condition holds — and remembers that it happened.

```jsonc
{
  "id": "LED-OVERCURRENT",
  "severity": "error",
  "phase": "runtime",
  "when": "avg(I('A'), 0.05) > 0.03",
  "title": "LED current too high",
  "explanation": "The LED is carrying {value} (limit {limit}). It will overheat and fail.",
  "suggestion": "Add a series resistor, or increase the one that is there.",
  "measure": { "expr": "avg(I('A'), 0.05)", "limit": 0.03, "unit": "A" },
  "effect": { "damage": "burn", "afterSeconds": 0.5 },
}
```

| Field         | Required | Meaning                                                                                                                                                                          |
| ------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | yes      | Upper-case words joined by dashes. Unique within the part. Prefix it with the part kind (`LED-`, `MOTOR-`).                                                                      |
| `severity`    | yes      | `error` (it breaks or is wrong), `warning` (it works badly or is at risk), `info`.                                                                                               |
| `phase`       | yes      | `runtime`: checked at every step while it runs. `static`: checked on the wiring alone; may only use topology functions and `prop`/`ctl`.                                         |
| `when`        | yes      | A true/false expression: the problem is present while it is true.                                                                                                                |
| `title`       | yes      | A short statement of the problem.                                                                                                                                                |
| `explanation` | yes      | What is wrong and why it matters. `{value}` and `{limit}` are replaced by the measured value and the limit, formatted with their unit (`62 mA`).                                 |
| `suggestion`  | yes      | How to fix it, concretely.                                                                                                                                                       |
| `measure`     | no       | `expr` (the measured quantity), `limit` (a number, or an expression of `prop`/`ctl` such as `"prop.powerRating"`), `unit` (`A`, `V`, `W`, …). Needed for `{value}`/`{limit}`.    |
| `effect`      | no       | `damage`: the name of a mode in the `damage` block; `afterSeconds`: how long `when` must hold before the part is destroyed (default 0). Only a runtime rule can damage the part. |

**Write rules from the datasheet's limits**, and average currents and powers over a sensible
window (`avg(…, 0.05)` for currents, `avg(…, 1)` for heat) so that a switching spike is not a
problem. Prefer a rule for anything the generic checks (section 19) do not already cover.

## 16. `damage`

What a destroyed part becomes (the user can switch realistic damage off; then rules only
report). Reset makes every part whole again.

```jsonc
"damage": {
  "burn": { "becomes": "open", "visual": { "selector": "#body", "class": "burned" } },
  "short": { "becomes": "short" },
  "degraded": { "becomes": { "elements": [ { "type": "resistor", "nodes": ["A", "K"], "params": { "r": 50 } } ] } }
}
```

- `becomes`: `"open"` (nothing passes), `"short"` (all pins joined through 1 mΩ), or
  `{ "elements": […] }` (another model, written like `model.elements`).
- `visual`: the class put on the selected drawing elements while destroyed. `burned` is styled
  by the app (black); other classes are applied but have no look of their own. In 3D the part
  turns to soot, all but its metal.
- Every `effect.damage` of a rule must name a mode defined here.

## 17. `selfTests`

Small circuits shipped inside the part. They run when the part is imported and in the
project's test suite. **A part whose self-test fails is not imported.**

```jsonc
{
  "name": "20 mA at 5 V with 150 Ω",
  "circuit": {
    "parts": [
      { "ref": "V1", "primitive": "vsource", "params": { "v": 5 } },
      { "ref": "R1", "primitive": "resistor", "params": { "r": 150 } },
      { "ref": "DUT", "self": true, "props": { "color": "red" } },
    ],
    "nets": [
      ["V1.+", "R1.1"],
      ["R1.2", "DUT.A"],
      ["DUT.K", "V1.-"],
    ],
  },
  "controls": { "pressed": true },
  "runFor": 0.01,
  "expect": [
    { "expr": "I('DUT.A')", "min": 0.017, "max": 0.022 },
    { "issue": "LED-OVERCURRENT", "present": false },
  ],
}
```

- `circuit.parts`: exactly one entry `{ "ref": …, "self": true }` (the part under test,
  optionally with `props`), and primitives from section 13 with plain parameter values.
  `{ "ref": "G", "primitive": "ground" }` with pin `gnd` ties a net to 0 V; without one, the
  negative terminal of the first source is 0 V.
- `circuit.nets`: each net lists the `ref.pin` names wired together. A pin in one net only.
- `controls`: control values of the part under test (beside `circuit`). A control it does not
  set has its `default`; properties of the part under test are set with `props` on its entry.
- `runFor`: seconds to simulate from an unpowered circuit (at most 10). **`0` solves the DC
  operating point** instead — use it for steady-state values.
- `expect`: at least one of `{ "expr": …, "min": …, "max": … }` (give `min`, `max` or both;
  `max` not below `min`) and `{ "issue": "<rule id of this part>", "present": true|false }`.
  Values are read at the end of `runFor`.

Write at least: one test of the normal operating point; for every rule, one test in which it
stays quiet and one in which it fires.

### A test master (since 1.3)

A part that talks a protocol needs something at the other end. A circuit entry with `master`
instead of `primitive` is a small script that drives and reads the part under test through
its own pins, as a microcontroller would:

```jsonc
{
  "ref": "M",
  "master": {
    "pins": ["SDA", "SCL"], // pin names of the master, wired as "M.SDA", "M.SCL"
    "volts": 3.3, // its logic supply, V (default 5)
    "source": "export default { init(ctx) { … } }",
  },
}
```

- The source is a behavior script (section 18) with the same `ctx`. Its pins start as inputs;
  they switch at 30 % and 70 % of `volts` and drive through 25 Ω.
- Expectations read what it kept as `master.<key>`: a master that stores the echo width in
  `ctx.state.width` is checked with `{ "expr": "master.width", "min": …, "max": … }`.
- The protocol helpers have a master side for this: `ctx.i2c.master(…)` and
  `ctx.spi.master(…)` (section 18).
- Give the master's pins pull-ups where the bus needs them, as primitives in the circuit.
- An issue a script raises with `ctx.raise` cannot be expected in a self-test, since it is not a
  rule of the part. Check the state that led to it instead. A script error or overrun in the
  part or the master fails the test.

## 18. Behavior scripts

For parts that a circuit of primitives cannot describe: sensors that talk a protocol, displays,
anything with logic inside. The script is a JavaScript module whose default export holds
callbacks. Scripts run in a sandbox: no DOM, no network (`fetch`, `XMLHttpRequest`,
`WebSocket`, `importScripts` are absent), no `import`, no timers but the simulation's; each
callback has a CPU budget of 200 ms (overrunning it raises `PART-SCRIPT-TIMEOUT`).
`Date.now()` and `Math.random()` are not available: use `ctx.time` and `ctx.random()`.

```js
export default {
  init(ctx) {}, // once per run
  onPinChange(ctx, pinId) {}, // a watched pin changed level
  onControl(ctx, controlId, value) {}, // the user operated a control
  tick(ctx, dt) {}, // periodically, once ctx.setTickPeriod() was called
  onReset(ctx) {}, // the simulation was reset
};
```

`ctx`:

| Member                                                                                                                                                                   | Meaning                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ctx.pin(id)`                                                                                                                                                            | A pin: `.voltage` (V), `.read()` (true, false, or null in the undefined band), `.mode(m)`, `.write(level)`, `.writeAnalog(volts)`, `.pull('up'                     | 'down'     | 'none')`, `.watch(options)`                 |
| `.mode(m)`                                                                                                                                                               | `'input'`, `'output'` (push-pull), `'open_drain'`, `'analog'` (driven by `writeAnalog`), `'hi_z'`                                                                  |
| `.watch({ edge: 'rising'                                                                                                                                                 | 'falling'                                                                                                                                                          | 'both' })` | Calls `onPinChange` on that edge of the pin |
| `ctx.prop`, `ctx.ctl`                                                                                                                                                    | Property and control values (read-only).                                                                                                                           |
| `ctx.state`                                                                                                                                                              | A plain object kept between callbacks; bindings and rules read it as `state.<key>`.                                                                                |
| `ctx.time`                                                                                                                                                               | Simulation time, s.                                                                                                                                                |
| `ctx.after(seconds, fn)`                                                                                                                                                 | Calls `fn(ctx)` that much simulation time later. The simulation steps exactly to that moment.                                                                      |
| `ctx.setTickPeriod(seconds)`                                                                                                                                             | Starts `tick` with that period. Use whole milliseconds: the circuit is solved every 1 ms anyway, and a tick between costs a step of its own for the whole circuit. |
| `ctx.random()`                                                                                                                                                           | A repeatable random number in [0, 1).                                                                                                                              |
| `ctx.log(...)`                                                                                                                                                           | A line in the part's log (the last 200 are kept). This build does not show the log yet.                                                                            |
| `ctx.raise({ ruleId, severity, title, explanation, suggestion })`                                                                                                        | Raises an issue of the part's own.                                                                                                                                 |
| `ctx.i2c.device(address, { onWrite, onRead })`, `ctx.spi.device({ cs, onTransfer })`, `ctx.uart({ rx, tx, baud, onByte })`, `ctx.onewire(pin, handlers)`, `ctx.pwm(pin)` | Protocol helpers, below.                                                                                                                                           |
| `ctx.display.buffer`, `ctx.display.flush()`                                                                                                                              | An RGBA pixel buffer of `visual.display` size, and showing it.                                                                                                     |

Pin logic levels follow the pin's `logic` block; drive strength its `logic.rOut`. A pin reads
`null` until the simulation has taken its first step. A watched pin that starts low gives no
call at the start; one that starts high gives a call at the first step (it rose from nothing).

**Protocol helpers.** Every pin option names a pin of the part and has the default shown.

| Helper                                                                             | What it does                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.i2c.device(address, { sda: 'SDA', scl: 'SCL', onWrite, onRead })`             | A 7-bit device. `onWrite(byte, index)` for each byte written to it, `index` counting from 0 in each transfer; `onRead()` returns the next byte to send (0xFF when it returns nothing). It acknowledges its address. |
| `ctx.i2c.master({ sda, scl, frequency: 100e3 })`                                   | Returns `{ write(address, bytes, done?), read(address, count, done), transfer(address, bytes, count, done) }`; `done(ack)` after a write, `done(bytes, ack)` after a read. For test masters.                        |
| `ctx.spi.device({ cs: 'CS', sck: 'SCK', mosi: 'MOSI', miso: 'MISO', onTransfer })` | Mode 0. While `cs` is low, `onTransfer(byteIn)` is called for each byte and returns the byte to shift out next.                                                                                                     |
| `ctx.spi.master({ cs, sck, mosi, miso, frequency: 1e6 })`                          | Returns `{ transfer(bytes, done?) }`; `done(bytesIn)`. For test masters.                                                                                                                                            |
| `ctx.uart({ rx: 'RX', tx: 'TX', baud: 9600, onByte })`                             | 8N1. `onByte(byte)` for each byte received; returns `{ write(bytes) }`.                                                                                                                                             |
| `ctx.pwm(pin)`                                                                     | `.duty` (0–1) and `.frequency` (Hz) of the last full period seen on the pin; 0 before one has been seen. Does not change which edges the script watches.                                                            |
| `ctx.onewire(pin, handlers)`                                                       | Not available in this build: using it is a script error. Single-wire sensors such as the DHT22 time their pulses with `watch` and `ctx.after`.                                                                      |
| `ctx.audio.tone(frequency, volume)`                                                | Accepted; this build plays no sound yet.                                                                                                                                                                            |

Bytes may be given as a number, an array of numbers or a string. The helpers decode and drive
the real pin voltages, so a missing pull-up or a wrong level is seen by the bus as it would be.

## 19. What the app checks without your help

You do not write rules for these: they come from what the pins and properties declare.

**Before a run (wiring):** `NET-SHORT-SUPPLY`, `NET-OUTPUT-CONTENTION`, `NET-PINTYPE-CONFLICT`,
`PIN-OVERVOLTAGE-STATIC`, `PIN-UNDERVOLTAGE-SUPPLY`, `LOGIC-LEVEL-MISMATCH`,
`PIN-REQUIRED-UNCONNECTED`, `PIN-INPUT-FLOATING`, `PART-REVERSED`, `PART-SELF-SHORTED`,
`LED-NO-SERIES-RESISTANCE`, `GND-NOT-COMMON`, `BUS-MISSING-PULLUP`, `LOAD-ON-GPIO`,
`INDUCTIVE-NO-FLYBACK`, `MCU-PIN-CAPABILITY`, `NET-ISLAND`, `WIRE-DANGLING`.

**While it runs:** `PIN-OVERVOLTAGE`, `PIN-NEGATIVE-VOLTAGE`, `PIN-OVERCURRENT`,
`PART-OVERPOWER` (from the `powerRating` property), `SUPPLY-OVERLOAD`, `CAP-OVERVOLTAGE` (from
`voltageRating`), `CAP-REVERSE`, `LOGIC-UNDEFINED-LEVEL`, `BUS-CONTENTION-RUNTIME`,
`SOLVER-NOT-CONVERGING`, `PART-DESTROYED`.

A part rule with the same id as one of these replaces the generic check for that part.

So: **fill in `type`, `limits`, `operating`, `logic`, `required`, `polarity` honestly** and the
part is checked well.

## 20. Validation: what makes a file load

The schema (`part.schema.json`) and these checks; every problem is reported with the path of
the field (`pins[3].limits.vMax: expected number`):

- ids unique: pins, properties, controls, rules, solids, element ids;
- every pin, node, property, control, damage mode, solid and selector that is referred to
  exists (with a "did you mean …" when it is close);
- every expression parses and uses only what its place allows (section 14);
- ranges make sense: `max` > `min`, `vih` > `vil`, `operating` inside `limits`, defaults within
  range and among the options;
- the drawing passes the SVG rules (section 10);
- element parameters are known for their type, required ones present, values of the right kind;
- self-test circuits are well formed, and **every self-test passes**.

Warnings (the part still loads): a pin outside the drawing, a pin the model never touches.

## 21. Common mistakes

- **Units with prefixes:** `"r": "4.7k"` is not a number. Write `4700`.
- **Milliamps as amps:** a 20 mA limit is `0.02`, not `20`.
- **Pins off the grid:** a part meant for a breadboard with pins 2.5 mm apart will not plug
  in. Use multiples of 2.54 mm between pins.
- **Positions in drawing units:** `position` is in mm, the SVG in its own units (10 per mm if
  you follow the advice). A pin at SVG x = 6 is at `0.6` mm.
- **The current sign:** `I('+')` of a battery delivering current is negative. Write
  `avg(abs(I('+')), 0.05) > 0.5`, or `0 - I('+')`.
- **Missing `required` on supply pins** — then an unconnected VCC is not reported.
- **A `measure` without `{value}` in the explanation**, or `{value}` without a `measure`.
- **A typo in an internal node** — `"nodes": ["n1", "K"]` and elsewhere `"N1"`: reported, since a
  node used once is not a node.
- **A rule that never fires in its self-test** because `runFor` is shorter than the `avg`
  window or the `afterSeconds` of its effect.
- **Expressions with JavaScript in them:** `Math.min`, `x ** 2`, `&&` with numbers, template
  strings — none of these exist. Use `min()`, `pow(x, 2)`.
- **Double quotes inside the SVG string** — they must be escaped in JSON. Use single quotes in
  the SVG.
- **Comments and trailing commas** left in by habit are fine; single-quoted JSON strings,
  unquoted keys and `undefined` are not.
- **Forgetting `schemaVersion: "1.2"`** while using a `supply` element or instrument readouts,
  `"1.3"` while using a test master, or `"1.4"` while giving an op-amp `gbw` or `slewRate`.
- **A rule on a low `avg` that fires at power-up**, because the window counts the time before
  the start as zero (section 14). Start it with `t() > <window> &&`.
- **A display selector that is not one `<rect>`** (a `<g>`, or a class shared by several
  elements): the picture needs one rectangle to be placed on.

## 22. Checking your file

- In the app: **Import part** in the library (or drop the file onto the window). Problems are
  listed precisely and nothing is imported; a valid part is shown with its pins, ratings, rules
  and self-test results before you add it.
- On the command line, in the project:
  - `npm run part -- validate my-part.part.json` — format, consistency, script and self-tests;
  - `npm run part -- test my-part.part.json` — every self-test expectation with its value;
  - `npm run part -- preview my-part.part.json --svg out.svg` — what the file contains.
