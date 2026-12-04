import { PART_SCHEMA_VERSION } from '@circuit-sim/parts';

export function StatusBar() {
  return (
    <footer className="status-bar">
      <span className="status-bar__state">Simulation is not available in this build</span>
      <span className="status-bar__meta">Part format {PART_SCHEMA_VERSION}</span>
      <span className="status-bar__meta">Version {__APP_VERSION__}</span>
    </footer>
  );
}
