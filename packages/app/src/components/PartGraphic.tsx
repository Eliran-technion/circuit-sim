import type { LoadedPart } from '@circuit-sim/parts';
import type { Point, Rotation } from '@circuit-sim/sim';
import { memo } from 'react';
import { partMarkup, partViewBox } from '../editor/part-markup.ts';

interface PartGraphicProps {
  readonly part: LoadedPart;
  /** Makes the ids inside the drawing unique; the instance reference in the editor. */
  readonly scope: string;
  /** Bench position of the drawing's centre, mm. */
  readonly position: Point;
  readonly rotation: Rotation;
  readonly opacity?: number;
}

/** A part's 2D drawing, placed on the bench. Coordinates are millimetres. */
export const PartGraphic = memo(function PartGraphic({
  part,
  scope,
  position,
  rotation,
  opacity,
}: PartGraphicProps) {
  const { widthMm, heightMm } = part.definition.visual;
  return (
    <g
      transform={`translate(${position.x} ${position.y}) rotate(${rotation})`}
      opacity={opacity}
      data-part={scope}
    >
      <svg
        x={-widthMm / 2}
        y={-heightMm / 2}
        width={widthMm}
        height={heightMm}
        viewBox={partViewBox(part)}
        overflow="visible"
        // The markup is rebuilt from the drawing that passed the part loader's allow-list.
        dangerouslySetInnerHTML={{ __html: partMarkup(part, scope) }}
      />
    </g>
  );
});
