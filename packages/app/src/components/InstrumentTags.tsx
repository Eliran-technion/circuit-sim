import type { Point } from '@circuit-sim/sim';
import type { Scene } from '../editor/scene.ts';
import { instrumentDisplay } from '../instruments/displays.ts';
import { useSimStore } from '../state/sim-store.ts';

interface InstrumentTagsProps {
  readonly scene: Scene;
  /** Where the middle of a part is on screen, in pixels inside the view. */
  readonly place: (instanceId: string, centre: Point) => { left: number; top: number } | null;
}

/**
 * What the instruments' displays say, as tags over them (SPEC 13). The 3D view uses
 * these: there the drawing of a part is a picture on its top and cannot be written into
 * as it can in the 2D view.
 */
export function InstrumentTags({ scene, place }: InstrumentTagsProps) {
  // All of them as one text, so that this is redrawn when a reading changes and not with every frame.
  const text = useSimStore((state) =>
    scene.project.parts
      .map((instance) => {
        const definition = scene.definitionOf(instance);
        const display =
          definition === undefined
            ? null
            : instrumentDisplay(definition, instance, state.snapshot?.parts[instance.instanceId]);
        return display === null || display.summary === ''
          ? ''
          : `${instance.instanceId}\t${display.summary}`;
      })
      .filter((line) => line !== '')
      .join('\n'),
  );
  if (text === '') return null;
  return (
    <>
      {text.split('\n').map((line) => {
        const [instanceId = '', summary = ''] = line.split('\t');
        const part = scene.project.parts.find((candidate) => candidate.instanceId === instanceId);
        const at = part === undefined ? null : place(instanceId, part.position);
        return at === null ? null : (
          <div
            key={instanceId}
            className="instrument-tag"
            style={at}
            role="status"
            aria-label={`Display of ${instanceId}`}
          >
            {summary}
          </div>
        );
      })}
    </>
  );
}
