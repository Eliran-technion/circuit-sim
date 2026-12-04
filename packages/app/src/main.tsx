import '@fontsource-variable/ibm-plex-sans';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { useUiStore } from './state/ui-store.ts';
import './styles/tokens.css';
import './styles/app.css';
import { applyTheme, watchSystemTheme } from './theme.ts';

applyTheme(useUiStore.getState().theme);
watchSystemTheme(useUiStore.getState().followSystemTheme);

const container = document.getElementById('root');
if (container === null) {
  throw new Error('index.html is missing the #root element.');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
