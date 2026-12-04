# Decisions

Choices made where the specification ([SPEC.md](SPEC.md)) left room, newest milestone last.
Each entry says what was decided and why, so it can be revisited later.

## M0 — scaffold

### D1. TypeScript 6.0.x, not 7

The latest TypeScript is 7.0.2, but `typescript-eslint` 8.74 (the type-aware linter) declares
support for `typescript >=4.8.4 <6.1.0`. Running the linter on an unsupported compiler would make
lint results untrustworthy, so TypeScript is pinned to `~6.0.3`. Move to 7 when
`typescript-eslint` supports it.

### D2. npm workspaces, packages consumed as source

One repository with npm workspaces (`packages/*`, `tools/*`). Each library's `package.json`
exports `./src/index.ts` directly. Vite, Vitest and Node all read the TypeScript source, so there
is no per-package build step and no build ordering to get wrong. Only the app is ever bundled.

### D3. Tools run under plain Node, no transpiler

Node 24+ runs TypeScript files directly by stripping the types. To stay compatible with that,
relative imports carry the `.ts` extension (`allowImportingTsExtensions`) and only erasable syntax
is allowed (`erasableSyntaxOnly`, `verbatimModuleSyntax`). `npm run part` is therefore just
`node tools/part-cli/src/main.ts`. A test starts the CLI as a real process to keep this working.

Consequence: Node `^24.0.0 || >=26.0.0` is required (`engines`, enforced by `.npmrc`). Node 25 is
excluded because Vitest 5 does not support it.

### D4. "Headless" is enforced by the compiler

`core`, `parts` and `mcu` each have two TypeScript configs. `tsconfig.json` compiles the source
with the ES library only — no DOM typings, no Node typings — so using `document` or `fs` there is
a compile error. `tsconfig.test.json` adds Node typings for test files only.

### D5. Dependency direction is enforced twice

`app → mcu → parts → core` (SPEC section 5) is checked by an ESLint `no-restricted-imports` rule
per package (source imports) and by `tests/architecture.test.ts` (`package.json` dependencies).
Both are needed because npm hoists every workspace package, which would otherwise let a forbidden
import resolve.

### D6. Strict type-aware linting from day one

ESLint uses `typescript-eslint`'s `strictTypeChecked` and `stylisticTypeChecked` presets.
`console` is banned in all code; tools write to `process.stdout` / `process.stderr`.

### D7. Browser tests run against the production build

Playwright starts `vite preview` on the built site (port 4173), not the dev server, so the smoke
tests exercise exactly what gets deployed. One test asserts that the page makes no request to any
other origin (SPEC 4.1: static site, works offline).

### D8. Relative asset base

Vite builds with `base: './'`. The same build works at a domain root and under
`https://<user>.github.io/<repo>/`, whatever the repository ends up being called.

### D9. The theme is stored in localStorage

SPEC 4.1 puts settings in IndexedDB. The theme is the one exception: it must be read synchronously
before first paint to avoid a flash of the wrong theme, and IndexedDB is asynchronous. A small
inline script in `index.html` sets it; a unit test keeps its storage key in sync with
`src/theme.ts`. With no stored choice the app follows the operating system, live.

### D10. Visual identity for the shell (provisional — SPEC 20.5 is an open question)

- Palette taken from the bench: instrument-chassis greys for panels, the blue-grey of an
  anti-static mat for the canvas, solder-mask green as the single accent. Red, black, amber and
  blue are kept out of the chrome because on the canvas they will mean supply, ground, warnings
  and rails.
- Typeface: IBM Plex Sans (variable), self-hosted through `@fontsource-variable/ibm-plex-sans` so
  no request leaves the app's origin. License OFL-1.1.
- Icons and the product mark are original SVGs drawn for this project.

### D11. Canvas scale

Part geometry is in millimetres. At 100 % zoom one millimetre is 4 screen pixels
(`PX_PER_MM` in `packages/app/src/view-scale.ts`), so the 2.54 mm pin grid is 10.16 px. The grid
and the scale bar on the empty canvas are both computed from these constants.

### D12. Unfinished features say so

Following "no fake physics" (SPEC 0.6), nothing in the shell shows a placeholder result. The Run
controls are disabled, each tool tab states that its feature is not in this build, and
`part-cli validate|test|preview` exits with code 2 and an explanation instead of printing a result
it did not compute.

### D13. Files created only when their milestone arrives

`docs/COMPONENT_FORMAT.md`, `packages/parts/schema/part.schema.json`, `docs/part-examples/` and
`public/parts/` are not stubbed. They appear with M2 / M7, complete, rather than sitting in the
repository as empty files that look like documentation.

### D14. Git setup

Single `main` branch with one commit per milestone for now; feature branches start with M1. There
is no remote yet — creating the GitHub repository (name, public or private) is the owner's call
and is raised at the M0 review. CI is defined in `.github/workflows/ci.yml` and will first run
when the repository is pushed.
