# From a datasheet to a part file — checklist

Work through this list in order with the datasheet open. The format itself is described in
[`COMPONENT_FORMAT.md`](COMPONENT_FORMAT.md); section numbers below refer to it. Fully worked,
commented examples are in [`part-examples/`](part-examples/).

## 0. Before you start

- [ ] Find the exact part number (`meta.mpn`) and the datasheet. Put its address in
      `meta.datasheetUrl`; with no address, leave the field out and say in `meta.notes`
      where the figures come from.
- [ ] Pick the `model.kind` (§12): `subcircuit` if the part can be described with resistors,
      sources, diodes, transistors, op-amps and switches; `behavioral` if it talks a protocol
      or has logic inside; `hybrid` if it is both (an electrical load plus logic); `mcu` for a
      board with a processor.
- [ ] Choose a kebab-case `id` that will never change: `ldr-gl5528`, `regulator-lm7805`.
- [ ] Start from the reference part closest to yours.

## 1. Identity — `meta` (§5)

- [ ] `name` as people say it, `manufacturer`, `mpn`, `category`.
- [ ] `tags`: search words, plus the ones the checks read: `led` for anything that lights up;
      `motor`, `relay`, `solenoid`, `servo`, `pump`, `heater`, `inductive` for heavy or inductive
      loads.
- [ ] `description`: one or two sentences: what it is, its main rating.

## 2. Pinout — `pins` (§8)

- [ ] One entry per physical pin, in the datasheet's pin order; `number` = package pin number.
- [ ] `type` for each: supply in, supply out, ground, input, output, open-drain, analogue,
      passive, no-connect. Pins marked "NC" are `no_connect`.
- [ ] `required: true` on supply and ground pins and on both leads of two-lead parts.
- [ ] `polarity` on polarised two-lead parts.
- [ ] `position`: on the 2.54 mm grid relative to each other if the part plugs into a
      breadboard; inside the drawing.

## 3. Absolute maximum ratings → `limits`

- [ ] The datasheet table "Absolute Maximum Ratings": supply voltage, input voltage range
      (often −0.3 V to VCC + 0.3 V), output current per pin → `limits.vMin`, `limits.vMax`,
      `limits.iMaxSource`, `limits.iMaxSink` on each pin it applies to.
- [ ] Ratings that belong to the whole part (power dissipation, total current, temperature)
      become `rules` (step 7) or a `powerRating` / `voltageRating` property.
- [ ] A voltage rating across a part without a ground pin (a resistor, a sensor with two
      leads) cannot go in `limits`: write a rule, `abs(V('1', '2')) > 150`.

## 4. Recommended operating conditions → `operating`

- [ ] Supply range → `operating.vMin` / `operating.vMax` on the supply pin. Must lie inside
      `limits`.

## 5. Logic thresholds → `logic`

- [ ] V<sub>IL</sub> / V<sub>IH</sub> → `logic.vil` / `logic.vih`. If the datasheet gives them as
      a fraction of the supply (0.3 VCC), write the fraction and set `relativeTo` to the supply
      pin's id.
- [ ] V<sub>OL</sub> / V<sub>OH</sub> (at the stated current) → `logic.vol` / `logic.voh`.
- [ ] "5 V tolerant" inputs → `logic.tolerant5V: true`.
- [ ] Microcontroller pins: `functions` with `ADC`, `INPUT_ONLY`, `STRAPPING` where they apply.

## 6. The model — `model` (§12, §13)

- [ ] Fit the parameters to the typical curves (forward voltage at two currents for a diode,
      gain for a transistor, input current for an IC). Say how in `meta.notes`.
- [ ] Energy must come from somewhere: a part that delivers current to a load draws it from
      its supply pin (see the regulator example), never from nowhere.
- [ ] Properties for what the user may change (`prop.*`), controls for what they operate while
      it runs (`ctl.*`), including physical quantities a sensor measures (light, temperature).

## 7. The typical application circuit → `rules` and `selfTests`

- [ ] For every rating a user can plausibly exceed and the generic checks do not already cover
      (§19): a rule (§15) with a `measure`, an honest `explanation` with `{value}` and
      `{limit}`, and a concrete `suggestion`. Average currents and powers over a window.
- [ ] If exceeding it destroys the part: an `effect` with `afterSeconds`, and a `damage` mode
      (§16).
- [ ] `selfTests` (§17): the datasheet's typical application circuit as the first test, with
      the values the datasheet states as expectations (generous `min`/`max` around them); then,
      for every rule, one test where it stays quiet and one where it fires.

## 8. Drawing and 3D — `visual` (§10, §11)

- [ ] `widthMm` × `heightMm` from the package drawing (seen from above).
- [ ] SVG at 10 units per mm, with the pins where `position` says; single quotes inside.
- [ ] Bindings for what the user should see change (a glow, a turning shaft).
- [ ] A simple `model3d`: a few solids and the leads.

## 9. When the datasheet is silent — `meta.notes`

- [ ] Choose the **conservative** value (the lower rating, the higher leakage) and **write the
      assumption** in `meta.notes`: "Maximum pin current not stated; 20 mA assumed, as for
      comparable parts."
- [ ] Say what is **not** modelled: tolerance, temperature drift, ageing, noise.

## 10. Check

- [ ] `npm run part -- validate my-part.part.json` passes, or the app's **Import part** shows no
      problems and all self-tests pass.
- [ ] Put it on the bench in its typical circuit and press Run: the numbers are what the
      datasheet says.
- [ ] Break the circuit on purpose (no resistor, too high a voltage): the right problem is
      reported, with the right numbers.
