import { useId } from 'react';

export function InspectorPanel() {
  const headingId = useId();

  return (
    <aside className="panel inspector" aria-labelledby={headingId}>
      <h2 className="panel__heading" id={headingId}>
        Inspector
      </h2>
      <p className="panel__note">Nothing selected.</p>
      <p className="panel__note">
        The properties, controls and live pin values of the selected part appear here.
      </p>
    </aside>
  );
}
