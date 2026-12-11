// @ts-check
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Dependency direction (spec section 5, plus the sim layer of decision D43):
 * app -> sim -> mcu -> parts -> core.
 * A package may import only from the layers below it. `forbidden` lists the
 * workspace packages each layer must never import.
 */
const layers = [
  { dir: 'packages/core', forbidden: ['parts', 'mcu', 'sim', 'app'] },
  { dir: 'packages/parts', forbidden: ['mcu', 'sim', 'app'] },
  { dir: 'packages/mcu', forbidden: ['sim', 'app'] },
  { dir: 'packages/sim', forbidden: ['app'] },
];

const layerRules = layers.map(({ dir, forbidden }) => ({
  name: `circuit-sim/layering/${dir}`,
  files: [`${dir}/**/*.{ts,tsx}`],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: forbidden.map((pkg) => ({
          group: [`@circuit-sim/${pkg}`, `@circuit-sim/${pkg}/*`],
          message: `Dependency direction is app -> sim -> mcu -> parts -> core. ${dir} must not import @circuit-sim/${pkg}.`,
        })),
      },
    ],
  },
}));

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/coverage/',
    'playwright-report/',
    'test-results/',
    'blob-report/',
  ]),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,

  {
    name: 'circuit-sim/typescript',
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        project: [
          './tsconfig.json',
          './e2e/tsconfig.json',
          './packages/*/tsconfig.json',
          './packages/*/tsconfig.test.json',
          './tools/*/tsconfig.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      // Numbers are formatted into user-facing messages all the time in this code base.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
    },
  },

  {
    // Plain JS config files are not part of any tsconfig.
    name: 'circuit-sim/javascript',
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },

  {
    name: 'circuit-sim/app',
    files: ['packages/app/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: { globals: globals.browser },
  },

  {
    // Command-line tools talk to the terminal through process.stdout/stderr, not console.
    name: 'circuit-sim/node-tools',
    files: ['tools/**/*.ts', 'tests/**/*.ts', 'e2e/**/*.ts', '*.config.ts'],
    languageOptions: { globals: globals.node },
  },

  {
    // Tests poke at fixtures they have just built: `list[0]!` there is an assumption the
    // test itself checks, and a wrong one fails the test rather than hiding a bug.
    name: 'circuit-sim/tests',
    files: ['**/*.test.{ts,tsx}', '**/tests/**/*.ts', 'e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  ...layerRules,

  prettier,
);
