/**
 * Adding a part of one's own (SPEC 15): import, the preview before anything is added,
 * conflicts with a part already there, and managing the parts in the library.
 */
import type { PartDefinition } from '@circuit-sim/parts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { lookupPart } from './library/catalog.ts';
import { useAnnouncementStore } from './state/announcement-store.ts';
import { useEditorStore } from './state/editor-store.ts';

/** The built-in resistor, made a part of one's own. */
function customResistor(changes: Partial<PartDefinition> = {}): PartDefinition {
  const base = lookupPart('resistor')?.definition;
  if (base === undefined) throw new Error('no resistor');
  return {
    ...base,
    id: 'my-resistor',
    meta: { ...base.meta, name: 'My resistor', tags: ['mine'] },
    ...changes,
  };
}

const fileOf = (name: string, content: unknown): File =>
  new File([typeof content === 'string' ? content : JSON.stringify(content)], name, {
    type: 'application/json',
  });

async function importThrough(user: ReturnType<typeof userEvent.setup>, ...files: File[]) {
  await user.upload(screen.getByLabelText('Part files to import'), files);
}

const library = () => within(screen.getByRole('complementary', { name: 'Part library' }));
const dialog = () => within(screen.getByRole('alertdialog'));

let downloads: { name: string; blob: Blob }[] = [];

beforeEach(() => {
  downloads = [];
  // jsdom has no object URLs; what a download hands to the browser is kept here instead.
  let next = 0;
  const blobs = new Map<string, Blob>();
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: (blob: Blob) => {
      next += 1;
      blobs.set(`blob:${next}`, blob);
      return `blob:${next}`;
    },
    revokeObjectURL: () => undefined,
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const blob = blobs.get(this.href);
    if (blob !== undefined) downloads.push({ name: this.download, blob });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('importing a part', () => {
  it('shows what the file holds before anything is added, then adds it to its category', async () => {
    const user = userEvent.setup();
    render(<App />);

    await importThrough(user, fileOf('my-resistor.part.json', customResistor()));

    const card = dialog();
    screen.getByRole('alertdialog', { name: 'Add My resistor to the library?' });
    card.getByRole('img', { name: 'Drawing of My resistor' });
    const pins = within(card.getByRole('region', { name: 'Pins' }));
    expect(pins.getAllByRole('row')).toHaveLength(3);
    within(card.getByRole('region', { name: 'Ratings and properties' })).getByText(
      'Power rating: 250 mW',
    );
    within(card.getByRole('region', { name: 'Rules' })).getByText(/RESISTOR-OVERPOWER/);
    const tests = within(card.getByRole('region', { name: 'Self-tests' }));
    expect(tests.getAllByText(/^Passed: /)).toHaveLength(3);
    expect(card.queryByRole('note')).toBeNull();
    expect(lookupPart('my-resistor')).toBeUndefined();

    await user.click(card.getByRole('button', { name: 'Add to library' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const passive = within(library().getByRole('list', { name: 'Passive' }));
    const item = passive.getByRole('button', { name: /^My resistor/ });
    expect(item.textContent).toContain('Custom');
    expect(lookupPart('my-resistor')?.definition.meta.name).toBe('My resistor');
    // In this test there is no browser storage: the user is told so.
    expect(document.querySelector('.notice--done')?.getAttribute('role')).toBe('status');
    expect(document.querySelector('.notice--done')?.textContent).toBe(
      'My resistor is in the library for this visit only: this browser does not allow storage.',
    );
    expect(useEditorStore.getState().notice).toBeNull();
    expect(useAnnouncementStore.getState().announcement).toBe(
      'My resistor is in the library for this visit only: this browser does not allow storage.',
    );

    // It is a part like any other: it can be put on the bench.
    await user.click(item);
    expect(useEditorStore.getState().mode).toMatchObject({
      kind: 'placing',
      partId: 'my-resistor',
    });
  });

  it('lists precisely what is wrong with a file that is not a valid part, and adds nothing', async () => {
    const user = userEvent.setup();
    render(<App />);
    const broken = customResistor();
    broken.pins = [{ ...broken.pins[0]!, type: 'resistive' as never }, broken.pins[1]!];

    await importThrough(
      user,
      fileOf('broken.part.json', broken),
      fileOf('junk.part.json', '{ "id": '),
    );

    screen.getByRole('alertdialog', {
      name: 'broken.part.json is not a valid part (1 more after this one)',
    });
    const problems = within(dialog().getByRole('list', { name: 'Problems in the file' }));
    problems.getByText('pins[0].type');
    expect(problems.getByText('pins[0].type').parentElement?.textContent).toMatch(
      /^pins\[0\]\.type: expected one of "power_in", .*got "resistive"$/,
    );
    dialog().getByRole('alert');

    await user.click(dialog().getByRole('button', { name: 'Next file' }));

    screen.getByRole('alertdialog', { name: 'junk.part.json is not a valid part' });
    dialog().getByText(/the file is not valid JSON \(line 1, column 9\)/);
    await user.click(dialog().getByRole('button', { name: 'Close' }));
    expect(lookupPart('my-resistor')).toBeUndefined();
  });

  it('refuses a part whose self-test fails, saying which', async () => {
    const user = userEvent.setup();
    render(<App />);
    const wrong = customResistor();
    wrong.selfTests = [
      {
        ...wrong.selfTests![0]!,
        name: 'Expects the impossible',
        expect: [{ expr: "I('DUT.1')", min: 1, max: 2 }],
      },
    ];

    await importThrough(user, fileOf('wrong.part.json', wrong));

    screen.getByRole('alertdialog', { name: 'My resistor cannot be added' });
    dialog().getByText(
      '1 of its self-tests fails: "Expects the impossible". A part must pass its own tests (SPEC 8.10). Nothing was imported.',
    );
    within(dialog().getByRole('region', { name: 'Self-tests' })).getByText(
      /^Failed: Expects the impossible/,
    );
    expect(dialog().queryByRole('button', { name: 'Add to library' })).toBeNull();
  });

  it('will not let a part take the place of a built-in one', async () => {
    const user = userEvent.setup();
    render(<App />);

    await importThrough(user, fileOf('resistor.part.json', customResistor({ id: 'resistor' })));

    dialog().getByText(/^The id "resistor" belongs to a part that comes with the app\./);
    expect(lookupPart('resistor')?.definition.meta.name).toBe('Resistor');
  });

  it('says so when a file cannot be read, and goes on with the others', async () => {
    const user = userEvent.setup();
    render(<App />);
    const gone = fileOf('gone.part.json', '{}');
    gone.text = () => Promise.reject(new Error('A requested file or directory could not be found'));

    await importThrough(user, gone, fileOf('my-resistor.part.json', customResistor()));

    screen.getByRole('alertdialog', {
      name: 'gone.part.json is not a valid part (1 more after this one)',
    });
    dialog().getByText(
      /the file could not be read \(A requested file or directory could not be found\)/,
    );
    await user.click(dialog().getByRole('button', { name: 'Next file' }));
    screen.getByRole('alertdialog', { name: 'Add My resistor to the library?' });
  });

  it('says so when a script is inside, before anything runs', async () => {
    const user = userEvent.setup();
    render(<App />);
    const scripted = {
      ...customResistor({ id: 'my-scripted' }),
      model: { kind: 'behavioral', language: 'js', source: 'export default { init(ctx) {} }' },
      rules: [],
      damage: undefined,
      selfTests: [],
    };

    await importThrough(user, fileOf('scripted.part.json', scripted));

    expect(dialog().getByRole('note').textContent).toMatch(/^This part contains script code\./);
  });
});

describe('a part that is already there', () => {
  async function addOriginal(user: ReturnType<typeof userEvent.setup>) {
    await importThrough(user, fileOf('my-resistor.part.json', customResistor()));
    await user.click(dialog().getByRole('button', { name: 'Add to library' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
  }

  it('is recognised when the same file is imported again', async () => {
    const user = userEvent.setup();
    render(<App />);
    await addOriginal(user);

    await importThrough(user, fileOf('again.part.json', customResistor()));

    screen.getByRole('alertdialog', { name: 'My resistor is already in the library' });
  });

  it('is replaced by a newer version on "Replace", everywhere it is used', async () => {
    const user = userEvent.setup();
    render(<App />);
    await addOriginal(user);
    const newer = customResistor({ version: '1.1.0' });
    newer.meta = { ...newer.meta, description: 'Now with a better description.' };

    await importThrough(user, fileOf('newer.part.json', newer));

    screen.getByRole('alertdialog', { name: 'Another version of My resistor is in the library' });
    dialog().getByText(
      /The library has version 1\.0\.0 of this part; the file is version 1\.1\.0, which is newer\./,
    );
    await user.click(dialog().getByRole('button', { name: 'Replace' }));

    await waitFor(() => {
      expect(lookupPart('my-resistor')?.definition.version).toBe('1.1.0');
    });
    // One entry, the new one: nothing is left of the old version in the library.
    expect(library().getAllByRole('button', { name: /^My resistor/ })).toHaveLength(1);
  });

  it('is kept beside the new one, under an id of its own, on "Keep both"', async () => {
    const user = userEvent.setup();
    render(<App />);
    await addOriginal(user);

    await importThrough(user, fileOf('newer.part.json', customResistor({ version: '2.0.0' })));
    await user.click(dialog().getByRole('button', { name: 'Keep both' }));

    await waitFor(() => {
      expect(lookupPart('my-resistor-v2-0-0')?.definition.meta.name).toBe('My resistor (2.0.0)');
    });
    expect(lookupPart('my-resistor')?.definition.version).toBe('1.0.0');
  });
});

describe('managing the parts in the library', () => {
  async function addPart(user: ReturnType<typeof userEvent.setup>) {
    await importThrough(user, fileOf('my-resistor.part.json', customResistor()));
    await user.click(dialog().getByRole('button', { name: 'Add to library' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
  }

  it('exports a part as its file, and every custom part as one zip', async () => {
    const user = userEvent.setup();
    render(<App />);
    await addPart(user);

    await user.click(library().getByRole('button', { name: 'Manage My resistor' }));
    await user.click(dialog().getByRole('button', { name: 'Export file' }));

    expect(downloads[0]?.name).toBe('my-resistor.part.json');
    const exported = JSON.parse(await downloads[0]!.blob.text()) as PartDefinition;
    expect(exported).toEqual(customResistor());

    await user.click(dialog().getByRole('button', { name: 'Close' }));
    await user.click(library().getByRole('button', { name: 'Export all custom parts (1)' }));
    expect(downloads[1]?.name).toBe('custom-parts.zip');
    expect(downloads[1]?.blob.type).toBe('application/zip');
  });

  it('duplicates a part under a new id', async () => {
    const user = userEvent.setup();
    render(<App />);
    await addPart(user);

    await user.click(library().getByRole('button', { name: 'Manage My resistor' }));
    await user.click(dialog().getByRole('button', { name: 'Duplicate' }));

    await waitFor(() => {
      expect(lookupPart('my-resistor-copy')?.definition.meta.name).toBe('My resistor (copy)');
    });
    library().getByRole('button', { name: 'Manage My resistor (copy)' });
  });

  it('deletes a part, asking first; a project that uses it keeps working', async () => {
    const user = userEvent.setup();
    render(<App />);
    await addPart(user);
    act(() => {
      useEditorStore.getState().startPlacing('my-resistor');
      useEditorStore.getState().pointerMove({ x: 20, y: 20 });
      useEditorStore.getState().pointerDown({ x: 20, y: 20 }, { shift: false });
      useEditorStore.getState().pointerUp({ x: 20, y: 20 });
    });
    expect(useEditorStore.getState().project.parts.map((part) => part.partId)).toEqual([
      'my-resistor',
    ]);

    await user.click(library().getByRole('button', { name: 'Manage My resistor' }));
    await user.click(dialog().getByRole('button', { name: 'Delete…' }));
    screen.getByRole('alertdialog', { name: 'Delete My resistor from the library?' });
    dialog().getByText(/The open project uses it and keeps its own copy/);
    await user.click(dialog().getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // Out of the library, still on the bench, marked as the project's own.
    expect(lookupPart('my-resistor')).toBeDefined();
    const item = library().getByRole('button', { name: /^My resistor/ });
    expect(item.textContent).toContain('Project');
    expect(library().queryByRole('button', { name: 'Manage My resistor' })).toBeNull();
  });
});

describe('dropping files onto the window', () => {
  it('imports part files', async () => {
    render(<App />);

    fireEvent.drop(window, {
      dataTransfer: { files: [fileOf('dropped.part.json', customResistor())], types: ['Files'] },
    });

    await screen.findByRole('alertdialog', { name: 'Add My resistor to the library?' });
  });
});

describe('parts kept in the repository (public/parts)', () => {
  it('are loaded at start-up from the list the build makes, and reported when broken', async () => {
    const files: Record<string, string> = {
      'parts/index.json': JSON.stringify(['repo-resistor.part.json', 'broken.part.json']),
      'parts/repo-resistor.part.json': JSON.stringify(
        customResistor({
          id: 'repo-resistor',
          meta: { ...customResistor().meta, name: 'Repo resistor' },
        }),
      ),
      'parts/broken.part.json': '{ "id": "broken" }',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          files[url] === undefined
            ? new Response('', { status: 404 })
            : new Response(files[url], { status: 200 }),
        ),
      ),
    );
    const { loadRepositoryParts } = await import('./library/custom-parts.ts');
    const { catalogEntry } = await import('./library/catalog.ts');

    const problems = await loadRepositoryParts();

    expect(catalogEntry('repo-resistor')?.source).toBe('repo');
    expect(catalogEntry('repo-resistor')?.builtIn).toBe(false);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^broken\.part\.json: /);
  });

  it('are none when the build made no list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('', { status: 404 }))),
    );
    const { loadRepositoryParts } = await import('./library/custom-parts.ts');

    expect(await loadRepositoryParts()).toEqual([]);
  });
});
