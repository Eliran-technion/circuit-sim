# build-service

The local compiler behind the **Build** button of the Code tab (spec sections 4.3 and 7.2). A
static web page cannot run a compiler, so this small Node server runs
[arduino-cli](https://arduino.github.io/arduino-cli/) on your computer and hands the compiled
program back to the page as Intel HEX.

You do not need it to run firmware: **Upload .hex** in the Code tab takes a program compiled
anywhere (in the Arduino IDE, _Sketch → Export Compiled Binary_).

## Start

Install arduino-cli and the AVR core once:

```
arduino-cli core install arduino:avr
```

Then, from the repository folder, start the service and leave it running while you work:

```
npm run build-service
```

It prints the address it listens on and stops with Ctrl+C.

| Option                 | Default                                  | Meaning                                                                                                                 |
| ---------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `--port <n>`           | 3220, or `BUILD_SERVICE_PORT`            | Port on `127.0.0.1`. The app looks for 3220 unless it was built with `VITE_BUILD_SERVICE_URL`.                          |
| `--cli <path>`         | `arduino-cli` on the PATH, `ARDUINO_CLI` | The arduino-cli executable.                                                                                             |
| `--allow-origin <url>` | none                                     | Also accept requests from this page origin, e.g. `https://name.github.io` for a copy of the app on the web. Repeatable. |

Options go after `--`: `npm run build-service -- --port 3300`.

## What it does

- **`POST /build`** with `{ "board": "<fqbn>", "files": [{ "name", "content" }] }` compiles the
  sketch. It answers `{ "ok": true, "hex", "log", "messages" }`, or, when the sketch does not
  compile, `ok: false` with the compiler's errors in `messages` as
  `{ file, line, column, severity, message }`.
  Boards: `arduino:avr:uno`, `arduino:avr:nano:cpu=atmega328` and
  `arduino:avr:nano:cpu=atmega328old`.
- The sketch is one `.ino` file and any `.h`, `.cpp` or `.c` files beside it. A `libraries.txt`
  with one library per line, as the Library Manager names it (`Servo@1.2.2`), is installed with
  `arduino-cli lib install` before compiling.
- **`GET /health`** answers `{ ok, service, version, arduinoCli, boards }`.

## Safety

- It listens on the loopback interface only: nothing else on the network can reach it.
- It answers only pages served from this computer (`localhost`, `127.0.0.1`, `[::1]`) and the
  origins given with `--allow-origin`. Any other web page that tries is refused.
- It compiles one sketch at a time, in a temporary folder that is deleted afterwards, with a
  limit of 2 MB per request and 3 minutes per build. arduino-cli is run directly, never
  through a shell.

## License

arduino-cli is GPL-3.0 and the Arduino cores are LGPL-2.1. This service only runs arduino-cli
as a separate program, so neither is part of circuit-sim or distributed with it
([docs/THIRD_PARTY.md](../../docs/THIRD_PARTY.md)).
