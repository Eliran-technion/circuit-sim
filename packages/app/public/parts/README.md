# Parts kept in the repository

Every `.part.json` file in this folder is loaded when the app starts (SPEC 15.7), through the
same loader as a part the user imports, and appears in the library beside the built-in parts.
Put a part here when it should be part of every build of the app. The build lists the files in
`parts/index.json`; nothing else needs to change.

`npm run parts:check` validates the files here together with the built-in library.
