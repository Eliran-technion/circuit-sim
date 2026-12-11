# Third-party software

Every direct dependency, its license and why it is here (SPEC section 4.4). Licenses were read
from the npm registry when the dependency was added. Update this file in the same commit that adds,
removes or upgrades a dependency.

## Shipped to the user (bundled into the built site)

| Package                              | Version | License | Purpose                                  |
| ------------------------------------ | ------- | ------- | ---------------------------------------- |
| `react`                              | 19.3.1  | MIT     | UI library                               |
| `react-dom`                          | 19.3.1  | MIT     | UI library, DOM renderer                 |
| `zustand`                            | 5.1.0   | MIT     | UI state store                           |
| `@fontsource-variable/ibm-plex-sans` | 5.3.0   | OFL-1.1 | Self-hosted UI typeface (IBM Plex Sans)  |
| `three`                              | 0.187.0 | MIT     | 3D bench view (loaded when first opened) |

## Development only (never shipped)

| Package                       | Version | License    | Purpose                                     |
| ----------------------------- | ------- | ---------- | ------------------------------------------- |
| `typescript`                  | 6.0.3   | Apache-2.0 | Type checker                                |
| `vite`                        | 8.4.1   | MIT        | Dev server and bundler                      |
| `@vitejs/plugin-react`        | 6.3.1   | MIT        | React support for Vite                      |
| `vitest`                      | 5.1.2   | MIT        | Unit test runner                            |
| `ajv`                         | 8.20.0  | MIT        | Reference JSON Schema validator, tests only |
| `jsdom`                       | 31.0.1  | MIT        | DOM for unit tests of the app               |
| `@testing-library/react`      | 16.3.3  | MIT        | Render React components in tests            |
| `@testing-library/dom`        | 10.4.2  | MIT        | Peer of `@testing-library/react`            |
| `@testing-library/user-event` | 14.6.14 | MIT        | Simulate typing and clicking in tests       |
| `@playwright/test`            | 1.65.2  | Apache-2.0 | Browser smoke tests                         |
| `eslint`                      | 10.16.0 | MIT        | Linter                                      |
| `@eslint/js`                  | 10.0.1  | MIT        | ESLint's recommended rule set               |
| `typescript-eslint`           | 8.74.0  | MIT        | Type-aware lint rules for TypeScript        |
| `eslint-plugin-react-hooks`   | 7.1.1   | MIT        | Lint rules for React hooks                  |
| `eslint-plugin-react-refresh` | 0.5.8   | MIT        | Lint rules for hot-reload-safe components   |
| `eslint-config-prettier`      | 10.1.9  | MIT        | Turns off lint rules Prettier handles       |
| `globals`                     | 17.15.0 | MIT        | Lists of browser / Node global names        |
| `prettier`                    | 3.10.2  | MIT        | Code formatter                              |
| `@types/node`                 | 26.6.11 | MIT        | Node typings (tests and tools)              |
| `@types/react`                | 19.3.3  | MIT        | React typings                               |
| `@types/react-dom`            | 19.3.0  | MIT        | React DOM typings                           |
| `@types/three`                | 0.187.0 | MIT        | three.js typings                            |

## Transitive dependencies

Scan of `package-lock.json` on 2026-12-04: 251 installed packages.

| License       | Packages |
| ------------- | -------- |
| MIT           | 191      |
| Apache-2.0    | 21       |
| MPL-2.0       | 12       |
| ISC           | 11       |
| BSD-2-Clause  | 8        |
| BlueOak-1.0.0 | 3        |
| BSD-3-Clause  | 3        |
| OFL-1.1       | 1        |
| CC-BY-4.0     | 1        |

Two entries are outside the preferred MIT/BSD/Apache set. Both are build-time only and no part of
them is shipped in the built site:

- `lightningcss` and its per-platform binaries (MPL-2.0) — CSS processing inside Vite. Used
  unmodified, which MPL-2.0 permits without further obligations.
- `caniuse-lite` (CC-BY-4.0) — browser-support data used by the build tools.

## GitHub Actions

`actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-artifact@v7` — MIT, run only in CI.

## Not yet added

`avr8js`, `rp2040js`, Monaco and `arduino-cli` are named in the specification and will be recorded
here when their milestones add them.
