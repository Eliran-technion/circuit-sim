# build-service

Optional local service for compiling firmware. A static web page cannot run a compiler, so the
editor's **Build** button will call a small Node server on `localhost` that wraps `arduino-cli`
and returns the compiled `.hex` / `.uf2` file to the page (spec sections 4.3 and 7.2).

**Status: not implemented yet.** This folder reserves the workspace package. The service is
built in milestone M9, together with the code editor and the Serial Monitor. Until then there is
nothing to start here.

Uploading a pre-compiled `.hex` / `.uf2` / `.bin` file will always work without this service.
