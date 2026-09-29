<div align="center">

# DT-Change-Inspector

**A desktop tool for bi-temporal remote-sensing image change inspection — flicker comparison, 256-color mask annotation, and offline AI-assisted selection.**

[![Version](https://img.shields.io/badge/version-3.3.4-blue)](../../releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20x64-lightgrey)](../../releases)
[![Built with](https://img.shields.io/badge/Electron-43%20%2B%20MobileSAM%20ONNX-9cf)](https://github.com/ChaoningZhang/MobileSAM)

English | [简体中文](README.zh-CN.md)

</div>

Annotating bi-temporal change-detection data means flipping back and forth between two phases of large orthoimages, spotting what changed, and painting per-class masks. Generic image editors don't fit this loop: they lack phase-synced comparison, and they don't tie mask pixels to a label color system. **DT-Change-Inspector was built for exactly this loop** and is used in daily annotation production.

<div align="center">
  <img src="docs/screenshot-main.png" width="960" alt="Main UI: A/B phases side by side with annotation outlines and the full toolbar" />
  <p><sub>Main UI — A/B phases side by side, annotation outlines, and the full toolbar</sub></p>
</div>

Everything runs **fully offline** — images never leave the machine.

## Features

**Bi-temporal comparison**
- A/B phases side by side, or rapid **flicker** at 5 speeds (150 / 250 / 350 / 600 / 1000 ms)
- Swap phase order per image (`Space`/`Tab`), or physically swap the A/B files on disk (`X`) to turn "disappeared" into "appeared"
- Pan / zoom with middle-drag and wheel; reset with `R`

**Annotation**
- **256 labels**, each with its own color, name, and a **custom hotkey** (single keys or combos like `Ctrl+Alt+1`)
- Polygon annotation (`Q`) with guide line and edge snapping; Enter or right-click to commit, `Backspace` to remove the last point
- Connected-region delete by color (`E`), plus `Shift`+click to erase with a polygon
- Labels live in `mask_labels.json`; if the install directory is read-only, config safely falls back to the user profile

**AI-assisted selection (MobileSAM, offline)**
- Bundled MobileSAM ONNX models (encoder + quantized decoder) run locally via `onnxruntime-node` — no Python, no GPU, no upload
- `F` to start: left-click inside the target as a **positive point**, `Shift`+click / right-click as **negative points** to trim the candidate, `Enter` to write it into the current label color
- The first click computes the image embedding; follow-up point refinements are much faster
- SAM outlines what the clicks suggest — whether it is a *real* temporal change stays a human decision

**Safe data workflow**
- `Delete` moves the current A/B/Mask group into `deleted_pairs/` (recycle bin), `U`/`Ctrl+Z` restores it; `Shift+Delete` removes permanently with confirmation
- Mask is always saved with the same filename as the A/B pair

**Built for 4K imagery**
- Rapid page-through renders only the frame you stop on, renders are cancelable, and interaction uses a lightweight preview that snaps back to full resolution when you pause
- Recently decoded images are cached with an LRU policy so memory doesn't grow with the dataset
- Mask saving and large connected-region deletes run async in the main process — the UI stays responsive

## Data layout

```
dataset/
├─ A/        # phase-1 images
├─ B/        # phase-2 images (same filenames as A/)
└─ Mask/     # output masks (same filenames as A/B)
```

Supported formats: `png`, `jpg`, `jpeg`, `tif`, `tiff`, `bmp`, `webp`.
Existing Mask folders and `mask_labels.json` from older versions work as-is.

### Mask format

- A label's color **is** its class value: annotation pixels are written in the label's exact RGB.
- Background is always pure black `(0, 0, 0)`.
- The red outline shown in the UI is view-only and never written to the mask.
- Any non-black color can be used as a label, including pure white.

## Getting started

### End users

Grab the latest installer (NSIS, ~155 MB with models bundled) from the [Releases](../../releases) page and follow the wizard. The app starts maximized; closing the window hides it to the system tray — right-click the tray icon to quit for real.

### Developers

```bash
# Electron client
pnpm install

# Python side (legacy tkinter viewer / mask_core.py)
pip install -r requirements.txt

# Run
pnpm start
```

```bash
pnpm test         # Node unit tests
pnpm test:smoke   # in-app self test
pnpm build        # Windows NSIS installer -> release/
```

### Basic workflow

1. Launch and pick the **A**, **B** and **Mask** directories.
2. Flicker (`B`) or compare (`V`) to locate a change.
3. Switch to the phase where the target is visible (`Space`/`Tab`) — B phase for additions, A phase for removals — and press `F`.
4. Click inside the target, refine with negative clicks if needed, `Enter` to commit with the current label.
5. Page through with `A`/`D` and repeat. Toggle mask visibility with `S` to review.

## Keyboard shortcuts

| Key | Action |
|-----|--------|
| `A` / `←` | Previous image |
| `D` / `→` | Next image (rapid paging renders only the final frame) |
| `Space` / `Tab` | Toggle A/B phase |
| `B` | Flicker A/B |
| `V` | Side-by-side comparison |
| `X` | Swap A/B files on disk (press again to revert) |
| `S` | Show / hide mask |
| `C` | Label manager |
| `Q` | Polygon annotation |
| `E` | Delete annotation (click a connected region; `Shift`+click erases with a polygon) |
| `F` | AI selection (MobileSAM) |
| `Delete` | Move group to `deleted_pairs/` |
| `Shift+Delete` | Delete permanently (confirmed) |
| `U` / `Ctrl+Z` | Undo delete |
| `R` / `0` | Reset view |
| `+` / `-` / wheel | Zoom |
| Middle-drag | Pan |
| `Enter` | Commit annotation |
| `Backspace` | Remove last point |
| `Esc` | Cancel current operation |

Per-label hotkeys are recorded in the label manager (`C`) and work *during* polygon editing without losing painted points.

## Project structure

```
├─ electron/              # Electron app
│  ├─ main.js             # main process: windows, tray, dialogs, mask IO
│  ├─ core/               # pairs, labels, mask-service, sam-service, settings, coordinates
│  ├─ models/             # MobileSAM ONNX weights + license (committed)
│  └─ tests/              # node --test unit tests
├─ pair_change_viewer.py  # legacy tkinter version (v2.x), kept for reference
├─ mask_core.py           # shared mask logic for the Python side (pytest)
├─ mask_labels.json       # default 256-label palette
├─ .requirements/         # per-feature requirement docs, one folder per change
└─ release/               # build output (not committed)
```

## Tech stack

Electron 43 · onnxruntime-node 1.29 · sharp 0.35 · Node unit tests + pytest · electron-builder / NSIS

## License

Code is released under the [MIT License](LICENSE). The bundled MobileSAM weights follow their own license — see `electron/models/LICENSE-MobileSAM-in-the-Browser.txt`. MobileSAM: [ChaoningZhang/MobileSAM](https://github.com/ChaoningZhang/MobileSAM).
