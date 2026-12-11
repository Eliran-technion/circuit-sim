import { useEditorStore } from '../state/editor-store.ts';
import { CloseIcon } from './icons.tsx';

/** A message about the last thing that could not be done. Stays until dismissed or replaced. */
export function Notice() {
  const notice = useEditorStore((state) => state.notice);
  if (notice === null) return null;
  return (
    <div className="notice" role="alert">
      <span className="notice__text">{notice}</span>
      <button
        type="button"
        className="button button--icon notice__dismiss"
        aria-label="Dismiss message"
        onClick={() => {
          useEditorStore.getState().dismissNotice();
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
