# Realism pass — light, shade and materials

**Date:** 2026-12-13 (overnight, as the owner asked on 2026-12-12)
**Branch:** `realism-3d`, merged into `main`
**Scope:** make the 2D and 3D benches look like handling the real parts, without slowing the
app down and without touching the part format (SPEC 8–10).

## What changed

**3D bench**

- **Contact shadows** (D127): every part sits in a soft darkening of the surface under it,
  computed once per kind of part from its solids. Parts no longer look pasted on the bench.
- **Materials**: metal leads and pins are real metal reflecting the room; plastic, epoxy,
  ceramic and boards have their own roughness, with a clear coat in the realistic look;
  rubber is matte. The lens of an LED is clear plastic that lets light through.
- **Rounded edges**: boxes, cylinders and extruded bodies have small rounded or bevelled edges,
  so they catch the light the way moulded parts do. Their sizes are unchanged.
- **Lamps glow** (D128): a lit LED (and a board's power and pin-13 indicators) casts a halo and
  a pool of its colour on the surface under it. Its brightness is the binding's own level from
  the simulation, nothing else. A burnt LED never glows.
- **Wires** have a sheen along them and a smoother tube.
- **The bench** has a fine grain; the holes of a breadboard are sunk into its top.
- **Lighting** rebalanced: a warmer sun, a cooler sky, a little more of the room in reflections.
- **Two looks** (D129): _Realistic_ and _Fast_, switched at the bottom right of the 3D view and
  remembered. The view starts in Fast on a computer that draws WebGL in software (no graphics
  card), in Realistic otherwise.

**2D bench** (D130)

- Parts are lit from the upper left and drop a soft shadow; boards drop a wider one.
- Wires have a shadow under them and a highlight along them.
- In the Fast look the 2D bench is drawn flat, as before.

The part files, their drawings and their 3D descriptions are unchanged; `schemaVersion` stays
where it was.

## Before and after

Left before, right after, in the same camera positions:

- 3D: [before-after-3d.jpg](realism/before-after-3d.jpg) — Blink, 74HC595 LED bar, LCD,
  transistor motor (seen from low down).
- 2D: [before-after-2d.jpg](realism/before-after-2d.jpg).
- Nine more examples in 3D: [examples-3d.jpg](realism/examples-3d.jpg).
- "What's wrong with this circuit?" running with its burnt parts, in 2D, 3D Realistic, 3D Fast
  and after Reset: [burnt-and-fast.jpg](realism/burnt-and-fast.jpg).

## Measurements

At 1366×768, frames a second while turning the camera, the busiest examples:

| Example         | Graphics card, before → after | Software WebGL (Fast), before → after |
| --------------- | ----------------------------- | ------------------------------------- |
| Blink an LED    | 60 → 60                       | 29.5 → 27                             |
| 74HC595 LED bar | 60 → 60                       | 18.9 → 19.2                           |
| LCD example     | 60 → 60                       | 26 → 25.4                             |

Zooming the 2D bench stays at 60 frames a second with and without a graphics card. The
simulation keeps up with real time in every example, in both views (D131).

## Checks

- `npm run check` green (lint, format, typecheck, unit tests, build, browser tests).
- New unit tests: contact shadows, lamps and their glow, rounded geometry, the two looks, the
  breadboard's hole relief, the stored choice, 2D shading. The 3D browser test switches the look
  and points at a hole after each switch.
- Run by hand in the built app: all 13 examples in 2D and 3D, the switch, the ghost of a part
  being placed, burnt parts and Reset, the selection frame, dark theme; no console errors.
