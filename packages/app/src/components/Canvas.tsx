import { PIN_GRID_PITCH_MM } from '@circuit-sim/parts';
import type { CSSProperties } from 'react';
import { PX_PER_MM } from '../view-scale.ts';

const SCALE_BAR_MM = 10;

/**
 * The work surface. For now it only draws the 2.54 mm pin grid at true scale, with a
 * scale bar derived from the same constants. Placing and wiring arrive in milestone M3.
 */
export function Canvas() {
  const style = {
    '--grid-pitch': `${PIN_GRID_PITCH_MM * PX_PER_MM}px`,
    '--scale-bar-width': `${SCALE_BAR_MM * PX_PER_MM}px`,
  } as CSSProperties;

  return (
    <main className="canvas" aria-label="Canvas" style={style}>
      <div className="canvas__empty">
        <p className="canvas__empty-title">Nothing on the canvas yet</p>
        <p className="canvas__empty-text">
          Breadboards, parts and wiring are not part of this build yet.
        </p>
      </div>

      <div
        className="scale-bar"
        role="img"
        aria-label={`Scale bar: ${SCALE_BAR_MM} millimetres. Grid pitch ${PIN_GRID_PITCH_MM} millimetres.`}
      >
        <span className="scale-bar__rule" />
        <span className="scale-bar__label">{SCALE_BAR_MM} mm</span>
      </div>
    </main>
  );
}
