/**
 * The project: the single source of truth of what is on the bench (docs/SPEC.md, 5.1).
 * Everything here is plain, immutable data. Editing a project produces a new one, which
 * is what makes undo, autosave and sending it to a Worker trivial.
 */
import type { PinRef } from '@circuit-sim/core';
import type { LoadedPart, PartDefinition, Scalar } from '@circuit-sim/parts';

/** Version of the `.circuit.json` format written by this build. */
export const PROJECT_FILE_VERSION = 2;

/** A position on the bench, in millimetres. x grows to the right, y towards the viewer. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Clockwise rotation of a part as seen from above, in degrees. */
export type Rotation = 0 | 90 | 180 | 270;

/** SPEC 11: `stressed` is over the operating range, `destroyed` is past an absolute maximum. */
export type DamageState = 'ok' | 'stressed' | 'destroyed';

export interface PartInstanceData {
  /** Unique within the project, e.g. "R1". Must not contain a dot. */
  readonly instanceId: string;
  readonly partId: string;
  readonly partVersion: string;
  /** Where the centre of the part's drawing sits on the bench. */
  readonly position: Point;
  readonly rotation: Rotation;
  /** Property values that differ from the part's defaults. */
  readonly props: Readonly<Record<string, Scalar>>;
  /** Control values that differ from the part's defaults. */
  readonly controlValues: Readonly<Record<string, Scalar>>;
  readonly damageState: DamageState;
}

export interface WireData {
  readonly id: string;
  readonly from: PinRef;
  readonly to: PinRef;
  /** CSS hex colour. */
  readonly color: string;
  /** Bend points between the two ends, in order from `from` to `to`. */
  readonly path: readonly Point[];
}

export interface FirmwareData {
  /** Source files of the sketch, e.g. `sketch.ino`, or `sketch.js` in scripted mode. */
  readonly files: readonly { readonly name: string; readonly content: string }[];
  /**
   * How the board runs (SPEC 7.2, 7.3): `program` (the default) runs the compiled program;
   * `scripted` runs `sketch.js` in the script sandbox, which is not real firmware.
   */
  readonly mode?: FirmwareMode;
  /** The compiled program, built from the files or uploaded as a file. */
  readonly program?: FirmwareProgram;
  /** The board that runs it, by part reference. Absent: the first board of the project. */
  readonly board?: string;
}

export type FirmwareMode = 'program' | 'scripted';

/**
 * Prefix of the control values that hold a board's pin panel (SPEC 7.3), as
 * `panel:<pin>.<field>`, e.g. "panel:D13.mode". They are not controls of the part file.
 */
export const PANEL_CONTROL = 'panel:';

/** What the pin panel sets of a pin. */
export type PanelField = 'mode' | 'level' | 'duty' | 'frequency';

export interface FirmwareProgram {
  /** Where it came from: the uploaded file's name, or the sketch it was built from. */
  readonly name: string;
  /** The program as Intel HEX text. */
  readonly hex: string;
  /** For a program built here: a digest of the files it was built from. */
  readonly builtFrom?: string;
}

export interface ProjectSettings {
  /** SPEC 11: when off, overstress only warns and nothing burns. */
  readonly realisticDamage: boolean;
}

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly schemaVersion: number;
  readonly parts: readonly PartInstanceData[];
  readonly wires: readonly WireData[];
  readonly firmware: FirmwareData;
  /** Definitions of the parts used here that are not built in, so the file opens anywhere. */
  readonly embeddedPartDefs: readonly PartDefinition[];
  readonly settings: ProjectSettings;
}

/** Finds the loaded definition of a part by its id. */
export type PartLookup = (partId: string) => LoadedPart | undefined;

export function createProject(id: string, name = 'Untitled project'): Project {
  return {
    id,
    name,
    schemaVersion: PROJECT_FILE_VERSION,
    parts: [],
    wires: [],
    firmware: { files: [] },
    embeddedPartDefs: [],
    settings: { realisticDamage: true },
  };
}

export function samePin(a: PinRef, b: PinRef): boolean {
  return a.instanceId === b.instanceId && a.pinId === b.pinId;
}
