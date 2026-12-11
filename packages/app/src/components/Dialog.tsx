import { useEffect, useId, useRef, type ReactNode } from 'react';

interface DialogProps {
  readonly title: string;
  readonly children: ReactNode;
  /** The buttons, in reading order. The dialog focuses the first one. */
  readonly actions: ReactNode;
  /** Escape or a click outside the dialog. */
  readonly onDismiss: () => void;
  /** For a dialog with a lot to show: wider, and its body scrolls. */
  readonly wide?: boolean;
}

/** A small modal dialog for questions that must be answered before going on. */
export function Dialog({ title, children, actions, onDismiss, wide = false }: DialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const actionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement;
    actionsRef.current?.querySelector('button')?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      <div
        className={wide ? 'dialog dialog--wide' : 'dialog'}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onDismiss();
          }
          // Keep Tab inside the dialog.
          if (event.key === 'Tab') {
            const buttons = [...event.currentTarget.querySelectorAll('button')];
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <h2 className="dialog__title" id={titleId}>
          {title}
        </h2>
        <div className="dialog__body" id={bodyId}>
          {children}
        </div>
        <div className="dialog__actions" ref={actionsRef}>
          {actions}
        </div>
      </div>
    </div>
  );
}
