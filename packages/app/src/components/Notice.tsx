import { useAnnouncementStore } from '../state/announcement-store.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { CloseIcon } from './icons.tsx';

/** A short confirmation that something was done. Goes away by itself. */
function Announcement({ raised }: { raised: boolean }) {
  const announcement = useAnnouncementStore((state) => state.announcement);
  if (announcement === null) return null;
  return (
    <div className="notice notice--done" role="status" data-raised={raised}>
      <span className="notice__text">{announcement}</span>
      <button
        type="button"
        className="button button--icon notice__dismiss"
        aria-label="Dismiss message"
        onClick={() => {
          useAnnouncementStore.getState().dismiss();
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/**
 * A message about the last thing that could not be done, which stays until dismissed or
 * replaced, and above it, if there is one, a confirmation of the last thing done.
 */
export function Notice() {
  const notice = useEditorStore((state) => state.notice);
  if (notice === null) return <Announcement raised={false} />;
  return (
    <>
      <Announcement raised />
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
    </>
  );
}
