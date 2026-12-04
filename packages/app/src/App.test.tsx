import { PART_CATEGORIES, PART_SCHEMA_VERSION } from '@circuit-sim/parts';
import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';
import { THEME_STORAGE_KEY } from './theme.ts';

describe('application shell', () => {
  it('lays out the regions of spec section 12', () => {
    render(<App />);

    screen.getByRole('banner');
    screen.getByRole('complementary', { name: 'Part library' });
    screen.getByRole('main', { name: 'Canvas' });
    screen.getByRole('complementary', { name: 'Inspector' });
    screen.getByRole('tablist', { name: 'Tools' });
    screen.getByRole('contentinfo');
  });

  it('shows the part format version and the app version in the status bar', () => {
    render(<App />);

    const statusBar = within(screen.getByRole('contentinfo'));
    statusBar.getByText(`Part format ${PART_SCHEMA_VERSION}`);
    statusBar.getByText(/^Version \d+\.\d+\.\d+$/);
  });

  it('keeps the simulation controls disabled while there is no engine', () => {
    render(<App />);

    const transport = within(screen.getByRole('group', { name: 'Simulation' }));
    for (const name of ['Run', 'Pause', 'Reset']) {
      expect(transport.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true);
    }
  });
});

describe('part library panel', () => {
  it('lists every category of the part format', () => {
    render(<App />);

    const items = within(screen.getByRole('list', { name: 'Categories' })).getAllByRole('listitem');
    expect(items).toHaveLength(PART_CATEGORIES.length);
  });

  it('filters the categories as the user types, ignoring case', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByRole('searchbox', { name: 'Search the part library' }), 'SENS');

    const items = within(screen.getByRole('list', { name: 'Categories' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Sensors']);
  });

  it('says so when nothing matches', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByRole('searchbox'), 'flux capacitor');

    expect(screen.queryByRole('list', { name: 'Categories' })).toBeNull();
    screen.getByText('No category matches “flux capacitor”.');
  });
});

describe('bottom tool tabs', () => {
  function selectedTabName(): string | null {
    return screen.getByRole('tab', { selected: true }).textContent;
  }

  it('offers the four tools and starts on Problems', () => {
    render(<App />);

    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs).toEqual(['Problems', 'Serial Monitor', 'Code', 'Scope']);
    expect(selectedTabName()).toBe('Problems');
    expect(screen.getByRole('tabpanel', { name: 'Problems' }).textContent).toContain(
      'No checks have run',
    );
  });

  it('switches the panel when a tab is clicked', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('tab', { name: 'Scope' }));

    expect(selectedTabName()).toBe('Scope');
    expect(screen.getByRole('tabpanel', { name: 'Scope' }).textContent).toContain(
      'No oscilloscope is connected',
    );
  });

  it('moves between tabs with the arrow, Home and End keys, wrapping at the ends', async () => {
    const user = userEvent.setup();
    render(<App />);

    screen.getByRole('tab', { name: 'Problems' }).focus();

    await user.keyboard('{ArrowRight}');
    expect(selectedTabName()).toBe('Serial Monitor');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Serial Monitor' }));

    await user.keyboard('{End}');
    expect(selectedTabName()).toBe('Scope');

    await user.keyboard('{ArrowRight}');
    expect(selectedTabName()).toBe('Problems');

    await user.keyboard('{ArrowLeft}');
    expect(selectedTabName()).toBe('Scope');

    await user.keyboard('{Home}');
    expect(selectedTabName()).toBe('Problems');
  });

  it('keeps only the selected tab in the Tab order', () => {
    render(<App />);

    const tabStops = screen.getAllByRole('tab').map((tab) => tab.tabIndex);
    expect(tabStops).toEqual([0, -1, -1, -1]);
  });
});

describe('theme switch', () => {
  it('toggles between light and dark and remembers the choice', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });
});
