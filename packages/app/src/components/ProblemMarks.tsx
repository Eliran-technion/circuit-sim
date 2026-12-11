import type { PinRef } from '@circuit-sim/core';
import { partBounds, type Point } from '@circuit-sim/sim';
import { marksOf, useProblems, type Mark } from '../editor/problems.ts';
import type { Scene } from '../editor/scene.ts';
import { useSimStore } from '../state/sim-store.ts';
import { useUiStore } from '../state/ui-store.ts';

type Place = { readonly left: number; readonly top: number } | null;

interface ProblemMarksProps {
  readonly scene: Scene;
  /**
   * Where a part is on screen, in pixels inside the view: given the corner of its
   * drawing where a mark sits when seen from above, and its centre. Null when out of sight.
   */
  readonly placePart: (instanceId: string, corner: Point, centre: Point) => Place;
  readonly placePin: (ref: PinRef, position: Point) => Place;
}

const SEVERITY_NAME = { error: 'error', warning: 'warning', info: 'note' } as const;

function describe(mark: Mark): string {
  const where = 'part' in mark.at ? mark.at.part : `${mark.at.pin.instanceId} ${mark.at.pin.pinId}`;
  const titles = mark.problems.map((problem) => problem.issue.title).join('; ');
  return `${where}: ${SEVERITY_NAME[mark.severity]}. ${titles}`;
}

/** How long a part smokes after it has failed, in seconds of simulation time. */
const SMOKE_SECONDS = 6;

/**
 * The parts of the running circuit that have just been destroyed, as one string, so
 * that what reads it is redrawn when a part fails and not with every frame.
 */
function smokingParts(state: ReturnType<typeof useSimStore.getState>): string {
  const { snapshot } = state;
  if (snapshot === null) return '';
  return Object.keys(snapshot.parts)
    .filter((instanceId) => {
      const damage = snapshot.parts[instanceId]?.damage;
      return (
        damage?.state === 'destroyed' &&
        damage.at !== undefined &&
        snapshot.time - damage.at < SMOKE_SECONDS
      );
    })
    .join(' ');
}

/**
 * Marks on the bench where something is wrong (SPEC 10.2: "badges on the canvas"): one
 * on every part a problem is about, or at the pin when it is about no part. Pointing at
 * a mark says what is wrong; clicking it opens the problem in the Problems panel. A part
 * that has just been destroyed gives off a little smoke (SPEC 11).
 *
 * The marks are laid over the view rather than drawn into it, so the 2D and the 3D view
 * show the same ones.
 */
export function ProblemMarks({ scene, placePart, placePin }: ProblemMarksProps) {
  const problems = useProblems();
  const smoking = useSimStore(smokingParts);
  const marks = marksOf(scene, problems);

  const partPlace = (instanceId: string): Place => {
    const part = scene.project.parts.find((candidate) => candidate.instanceId === instanceId);
    const definition = part === undefined ? undefined : scene.definitionOf(part);
    if (part === undefined || definition === undefined) return null;
    const bounds = partBounds(definition, part);
    return placePart(instanceId, { x: bounds.maxX, y: bounds.minY }, part.position);
  };

  return (
    <>
      {smoking
        .split(' ')
        .filter((instanceId) => instanceId !== '')
        .map((instanceId) => {
          const part = scene.project.parts.find((candidate) => candidate.instanceId === instanceId);
          const at =
            part === undefined ? null : placePart(instanceId, part.position, part.position);
          return at === null ? null : (
            <span key={instanceId} className="smoke" style={at} aria-hidden="true">
              <span className="smoke__puff" />
              <span className="smoke__puff" />
              <span className="smoke__puff" />
            </span>
          );
        })}
      {marks.map((mark) => {
        const at =
          'part' in mark.at ? partPlace(mark.at.part) : placePin(mark.at.pin, mark.at.position);
        const first = mark.problems[0];
        if (at === null || first === undefined) return null;
        return (
          <button
            key={mark.key}
            type="button"
            className={'part' in mark.at ? 'mark' : 'mark mark--pin'}
            data-severity={mark.severity}
            data-live={mark.live}
            data-mark={mark.key}
            style={at}
            aria-label={describe(mark)}
            onPointerDown={(event) => {
              // The mark is not part of the bench: pressing it edits nothing.
              event.stopPropagation();
            }}
            onClick={() => {
              useUiStore.getState().pointAtIssue(first.issue.id);
            }}
          >
            <span className="mark__sign" aria-hidden="true">
              {mark.problems.length > 1
                ? mark.problems.length
                : mark.severity === 'info'
                  ? 'i'
                  : '!'}
            </span>
            <span className="mark__tip" role="tooltip">
              {mark.problems.map((problem) => (
                <span key={problem.issue.id} className="mark__tip-line">
                  {problem.issue.title}
                </span>
              ))}
            </span>
          </button>
        );
      })}
    </>
  );
}
