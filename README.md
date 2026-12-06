# Hormuz – Fleet Command

Real-time naval command simulation set in the Strait of Hormuz.

## Where the game is going

See the [design doc](docs/DESIGN.md) and the [milestones](https://github.com/Grimmy46/Fleet-commander-/milestones) for the plan.

## Download the latest test build

Every push to `main` is tested and built automatically.

- [Installer (HormuzFleetCommand-Setup.exe)](https://github.com/Grimmy46/Fleet-commander-/releases/download/test-build/HormuzFleetCommand-Setup.exe)
- [Portable (HormuzFleetCommand.exe)](https://github.com/Grimmy46/Fleet-commander-/releases/download/test-build/HormuzFleetCommand.exe), no install needed
- [All test builds and notes](https://github.com/Grimmy46/Fleet-commander-/releases/tag/test-build)

The build is unsigned, so Windows SmartScreen may warn you. Click "More info" and then "Run anyway".

## How the automation works

`.github/workflows/test-build.yml` runs on every push and pull request:

1. **Tests:** syntax-checks every script, runs the simulation tests in Node, builds the game, then loads both the new game and the legacy 0.14 game in headless Chromium. Any script error, console error, missing file or failed check fails the build. Screenshots are attached to each run.
2. **Windows build:** packages the installer and portable exe with electron-builder, stamped `<major>.<minor>.<run number>` from `package.json` (currently 0.30.x).
3. **Publish:** on `main` only, replaces the rolling `test-build` pre-release with the new files.

Pull requests get the test and build (downloadable from the Actions run page) without publishing.

## Running from source

0.30 is a rebuild from scratch: a 2D, zoomable region map of the strait in a dark vector style, with one Arleigh Burke class destroyer you can sail. Plain JavaScript and HTML canvas, built with Vite and run in Electron.

Install [Node.js](https://nodejs.org) (LTS, version 22 or newer), then run `npm install` once.

| Command | What it does |
|---|---|
| `Play Hormuz.bat` or `npm start` | The 0.30 game with live reload: save a file in `src/` and the game updates instantly |
| `Play Legacy 0.14.bat` or `npm run legacy` | The old 0.14 canvas game |
| `npm run preview` | The 0.30 game from built files, exactly as the installer runs it |
| `npm test` | Simulation tests, then the browser smoke tests (needs `npm run build:renderer` first and Playwright, see below) |
| `npm run test:sim` | Simulation tests only (fast, no browser) |
| `npm run build` | Windows installer in `dist/` |

The browser smoke tests need Playwright, which is not a project dependency: `npm i --no-save playwright` and `npx playwright install chromium`. Set `CHROMIUM_PATH` to use a Chromium you already have.

## Project layout

| Path | Contents |
|---|---|
| `src/` | The 0.30 game: `sim/` simulation (no DOM, tested in Node), `render/` canvas drawing, `input.js`, `data/` coastline |
| `tools/` | Scripts that generate data, such as the coastline |
| `electron/main.js` | Electron entry point for both games |
| `game.html`, `js/`, `assets/` | Legacy 0.14 game, kept playable for reference |
| `tests/` | `sim.test.mjs` (simulation), `game-smoke-test.js` (0.30 in a browser), `smoke-test.js` (0.14 in a browser) |
| `docs/DESIGN.md` | Design doc |

See `README.txt` for 0.14 controls and details.
