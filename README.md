<p align="center"><img src="brand/logo.png" alt="FlowState" width="240"></p>

# FlowState

FlowState is a cytometry analysis program for fluorescence and mass cytometry data. It reads FCS
files and covers compensation, transforms, gating, clustering, statistics and figure layout. It runs
as a desktop app (Windows, macOS) or in a web browser; both are built from the same code and give
the same results.

<p align="center"><img src="docs/guide/img/screenshot.png" alt="Gating in FlowState: samples, population tree, a density plot with gates, and the inspector" width="900"></p>

> **For research use only.** FlowState is not a medical device and must not be used for diagnosis,
> treatment decisions or other clinical purposes.

The analysis engine is written in Rust. The desktop app runs it as native code; the browser build
runs it as WebAssembly. Gate counts, transforms and compensation are tested against FlowKit and
flowCore on public data sets, and FlowJo workspaces can be imported with a per-population count
comparison.

## Your data stay on your computer

There is no server and no account. Files are read locally, by native code in the desktop app or by
WebAssembly in the browser. Nothing is uploaded. The only network request the app makes is the
update check on the About page, and only when you click it.

The one exception is a feature you turn on yourself: with
[Claude](docs/guide/claude.md) connected, whatever it reads from the open project (sample
names, statistics, pictures of plots) goes to Anthropic. It is off unless you switch it on.

## Features

| Area | |
|---|---|
| Files | FCS 2.0, 3.0, 3.1 and 3.2 (integer, float and double data, also mixed per parameter, either byte order, `$PnE`/`$PnG`); spillover keywords; folders dropped in become groups; sample tables (CSV) tag samples by file name; FCS and CSV export of any population |
| Projects | A single `.flowstate` file holds the data and the analysis; save in place, autosave, recent projects |
| Transforms | Linear, log, logicle, biexponential and arcsinh, per parameter and per sample |
| Compensation | Matrices from the FCS files, per group; editable copies with live pair plots; CSV import and export; matrices computed from single-stain controls |
| Gating | Rectangle, polygon, ellipse, quadrant, range, magnetic and Boolean gates; population tree with counts; group gates with per-sample adjustments; density, contour, dot and histogram plots; overlays; undo and redo |
| Statistics | Count, % of parent, % of total, mean, median, geometric mean, SD, CV, robust CV, percentiles, mode; export to CSV, TSV, Excel and Prism; charts with paired and unpaired tests |
| Figures | Multi-page layout editor with plots, overlays, charts, text and tables; gating-strategy pages; one page per sample; SVG, PNG and PDF export |
| Analysis | PCA, t-SNE (including opt-SNE), UMAP, k-means, FlowSOM with metaclustering, PhenoGraph; heat maps, MEM scores, minimum spanning trees; clusters to gates; differential abundance and differential state between conditions |
| Quality control | Flow rate, signal stability, margin events and doublets, with exclusion gates |
| Mass cytometry | Bead normalisation, single-cell debarcoding, Gaussian parameter filtering |
| Exchange | Import of FlowJo `.wsp` workspaces and Gating-ML 2.0; export of gates as Gating-ML 2.0 and of tables as Excel workbooks |

## Getting started

Open the app and choose **Try with sample data**. This loads two public data sets:
`conventional_facs`, an 8-colour intracellular cytokine stain, and `cytof`, PBMCs stimulated with
BCR-XL and measured by mass cytometry. You can also drop your own `.fcs` files onto the window.

Ctrl/Cmd+K opens the command palette, F1 opens the help, `?` lists the keyboard shortcuts, and the
number keys 1 to 7 switch between screens.

Two tutorials work through the sample data:

- [Intracellular cytokine staining (flow cytometry)](docs/guide/tutorial-facs-ics.md)
- [B-cell receptor signalling (mass cytometry)](docs/guide/tutorial-cytof-bcrxl.md)

The [user guide](docs/user-guide.md) describes each screen.

## Working with Claude

[Claude Desktop](https://claude.com/download) or [Claude Code](https://code.claude.com/docs) can work in the open FlowState window: look at plots,
draw and adjust gates, read statistics, run clustering, make tables, charts and layout pages, and
save files. You see each change as it happens, and each is one step to undo. Switch it on in
Settings › Claude and press Connect; the [guide](docs/guide/claude.md) has the setup, the list of tools and
what is sent where.

## Install

What you need: Windows 10 or 11 (64-bit) for the Windows app; a recent macOS (Intel or Apple
Silicon) for the Mac app; a current Chrome or Edge for the browser version. 8 GB of memory is enough for most
experiments; large mass-cytometry sets are more comfortable with 16 GB.

- **Windows:** download `FlowState_<version>_x64-setup.exe` from the
  [Releases](../../releases) page. It installs for the current user and does not need
  administrator rights. The installer is not code-signed yet, so Windows SmartScreen may warn
  before it runs ([details](docs/engineering/windows-signing.md)).
- **Browser (Windows, macOS, Linux):** download `flowstate-web-<version>.zip` from the Releases
  page, unzip it and double-click `start.bat` (Windows) or `start.command` (macOS), or run
  `./start.sh` (Linux): it serves the folder on http://localhost:8765 and opens it (Python 3 is
  needed). Any static web server works too; the page does not run when opened as a file.
  Use Chrome or Edge: the test suite runs in
  Chromium. Firefox is not tested yet, and Safari does not yet work reliably. A browser tab can
  hold about 3.6 GB of event data (less on computers with under 8 GB of memory), a WebAssembly
  limit; the app asks before loading more. The desktop app has no such limit.
- **macOS:** download `FlowState_<version>_universal.dmg` (Intel and Apple Silicon), open it
  and drag FlowState to Applications. The app is not notarised by Apple yet, so macOS refuses it at
  first and may call it damaged. To allow it, open Terminal, paste
  `xattr -dr com.apple.quarantine /Applications/FlowState.app`, press Return, then open the app.
  The browser version in Chrome or Edge is the alternative
  ([details](docs/engineering/macos-signing.md)).
- **Linux desktop app:** build from source. Set up the toolchain as described under
  *Development*, run `cargo install tauri-cli --version "^2"`, then `cargo tauri build` in
  `apps/desktop/src-tauri`.

## Development

```bash
source env.sh && scripts/bootstrap.sh   # once: project-local toolchain
pnpm build:wasm                         # build the engine as WebAssembly
pnpm dev                                # http://localhost:5173
cargo nextest run && pnpm test          # unit tests
pnpm --filter @flowstate/e2e test       # Playwright tests (build the web app first)
scripts/verify-local.sh                 # lint, type checks, unit tests and the web build
scripts/build-windows-local.sh          # Windows installer, cross-compiled from Linux
```

`env.sh` and `scripts/bootstrap.sh` set up a self-contained toolchain inside the repository; they
were written for a Linux cluster without root access and work on any Linux machine.

Engineering notes are in [`docs/engineering/`](docs/engineering/): the engine API, the
architecture, algorithm notes, known correctness pitfalls and the FlowJo workspace format.

### Branches

- `main`: released versions.
- `dev`: the next release, integrated and tested.

## Help, problems and ideas

Help inside the app is on F1. If something does not work, a file does not open or a number differs
from another program, please [open an issue](../../issues); [CONTRIBUTING.md](CONTRIBUTING.md)
says what makes a report easy to act on, and [SECURITY.md](SECURITY.md) how to report a security
problem privately. Leave out anything that could identify a patient or donor.

## Citing

If FlowState contributes to published work, please cite the version you used. GitHub's "Cite this
repository" button gives the reference in APA and BibTeX form (from [CITATION.cff](CITATION.cff)):

> Abdul Ghafoor, N. *FlowState: flow and mass cytometry analysis* (version 1.1.0). University of
> Oxford. https://github.com/naeemmrz/flowstate

The About page of the app shows the version.

## Licence

FlowState is free software, released under the GNU General Public License, version 3
([LICENSE](LICENSE)). It comes with no warranty.

## Author

Naeem Abdul Ghafoor, TRIG lab, University of Oxford.
