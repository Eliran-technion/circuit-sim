import { useUiStore } from '../state/ui-store.ts';

/** What an empty bench says, in 2D and in 3D: how to start, or an example to open. */
export function EmptyBench() {
  const setProjectsDialog = useUiStore((state) => state.setProjectsDialog);
  return (
    <div className="canvas__empty">
      <p className="canvas__empty-title">The bench is empty</p>
      <p className="canvas__empty-text">
        Pick a part from the library on the left, then click here to put it down.
      </p>
      <button
        type="button"
        className="button canvas__empty-action"
        onClick={() => {
          setProjectsDialog('examples');
        }}
      >
        Or open an example
      </button>
    </div>
  );
}
