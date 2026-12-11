# Working agreement for Claude Code

The product and technical specification is `docs/SPEC.md`. Read it fully before changing code.
This file is the short version of its section 0 plus what a new session needs to get going.

## Rules from the specification

- **Talk to the owner in Hebrew** (questions, summaries, review requests). All code, comments,
  docs and the whole UI are in **English**.
- **Do the git work yourself** — the owner is new to git. Never leave him manual git steps.
- **Work milestone by milestone** (SPEC section 18). At the end of each: all checks green, a note
  in `docs/progress/M<n>.md`, a commit merged into `main` (and pushed once a remote exists), then
  **carry straight on to the next milestone**. The owner changed the spec's "stop and ask for
  review" rule on 2026-12-11: no approval stops; one message when the final product is ready.
- **Before reporting the product as ready, test it yourself in the running app**, the way the
  owner will see it, looking for crashes and bugs the automated tests missed.
- **The 3D bench view is part of the first release** (owner, 2026-12-11), not a later option as
  SPEC sections 2 and 20 say. See `docs/DECISIONS.md`.
- **SPEC sections 8–10 are a contract** (part package format, behavior API, rule engine). Other
  tools generate files against them. Never change them silently: bump `schemaVersion`, update
  `docs/COMPONENT_FORMAT.md`, tell the owner.
- **No fake physics.** Every number shown to the user comes from the solver or the emulator. A
  feature that does not exist yet says so; it never shows a placeholder result.
- Ambiguity: follow the reference products (SPEC section 2). If still unclear and expensive to
  undo, ask. Otherwise decide, record it in `docs/DECISIONS.md`, continue.
- Check the license of every new dependency and record it in `docs/THIRD_PARTY.md`. Prefer
  MIT/BSD/Apache. Never copy code, artwork or text from Wokwi, CRUMB or other proprietary products.

## Commands

- `npm run check` — everything CI runs (lint, format, typecheck, unit tests, build, e2e). Must be
  green before a milestone is called done.
- `npm run dev` — app on <http://localhost:5173>.
- `npm test`, `npm run e2e`, `npm run lint`, `npm run typecheck`, `npm run format`.
- `npm run part -- <command> <file>` — part file CLI.

## Conventions

- Dependency direction is `app → mcu → parts → core`. `core` and `parts` must run headless in
  Node and in a Worker; their source is compiled without DOM or Node typings to enforce that.
- Relative imports carry the `.ts` / `.tsx` extension. Only erasable TypeScript syntax (no enums,
  namespaces or parameter properties), so the tools run under plain `node` without a build step.
- Tests sit next to the code as `*.test.ts(x)` and import `describe` / `it` / `expect` from
  `vitest` explicitly.
- TypeScript is pinned to 6.0.x until `typescript-eslint` supports 7 (see `docs/DECISIONS.md`).
