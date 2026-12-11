import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Guards the one-way dependency rule of spec section 5, with the sim layer added by
 * decision D43: app -> sim -> mcu -> parts -> core.
 * ESLint blocks forbidden imports in source; this test blocks them in package.json,
 * where a wrong entry would otherwise go unnoticed because npm hoists every workspace.
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const SCOPE = '@circuit-sim/';

interface PackageJson {
  name: string;
  private?: boolean;
  type?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function readPackage(directory: string): PackageJson {
  return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as PackageJson;
}

function workspaceDirectories(group: 'packages' | 'tools'): string[] {
  return readdirSync(join(repoRoot, group), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(repoRoot, group, entry.name));
}

function workspaceDependencies(pkg: PackageJson): string[] {
  return Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.peerDependencies,
  })
    .filter((name) => name.startsWith(SCOPE))
    .sort();
}

/** Every workspace package the named package is allowed to depend on. */
const ALLOWED: Record<string, string[]> = {
  '@circuit-sim/core': [],
  '@circuit-sim/parts': ['@circuit-sim/core'],
  '@circuit-sim/mcu': ['@circuit-sim/core', '@circuit-sim/parts'],
  '@circuit-sim/sim': ['@circuit-sim/core', '@circuit-sim/mcu', '@circuit-sim/parts'],
  '@circuit-sim/app': [
    '@circuit-sim/core',
    '@circuit-sim/mcu',
    '@circuit-sim/parts',
    '@circuit-sim/sim',
  ],
  // Tools must stay headless: they may use the simulation layers but never the UI.
  '@circuit-sim/part-cli': [
    '@circuit-sim/core',
    '@circuit-sim/mcu',
    '@circuit-sim/parts',
    '@circuit-sim/sim',
  ],
  '@circuit-sim/build-service': [],
};

const allWorkspaces = [...workspaceDirectories('packages'), ...workspaceDirectories('tools')].map(
  readPackage,
);

describe('workspace layout', () => {
  it('contains exactly the packages of spec section 5', () => {
    expect(allWorkspaces.map((pkg) => pkg.name).sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it.each(allWorkspaces)('$name is a private ES module package', (pkg) => {
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe('module');
  });
});

describe('dependency direction: app -> sim -> mcu -> parts -> core', () => {
  it.each(allWorkspaces)('$name depends only on the layers below it', (pkg) => {
    const allowed = ALLOWED[pkg.name];
    expect(allowed, `no dependency policy for ${pkg.name}`).toBeDefined();
    for (const dependency of workspaceDependencies(pkg)) {
      expect(allowed, `${pkg.name} must not depend on ${dependency}`).toContain(dependency);
    }
  });

  it('keeps the core free of runtime dependencies', () => {
    const core = allWorkspaces.find((pkg) => pkg.name === '@circuit-sim/core');
    expect(Object.keys(core?.dependencies ?? {})).toEqual([]);
  });
});
