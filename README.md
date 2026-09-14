# DT Change Inspector

A desktop tool for change inspection in bi-temporal remote sensing imagery. It supports interactive viewing, multi-color mask annotation, and AI-assisted selection, all fully offline.

## Features

- **Bi-temporal comparison**: View image pairs from periods A and B side by side, with blink comparison, panning, and zooming.
- **Colored polygon annotation**: Supports 256 labels, numbered 0-255, each with a customizable color and keyboard shortcut.
- **AI-assisted selection**: Includes a built-in MobileSAM ONNX model that runs locally and offline, automatically tracing object outlines from a selected region.
- **Connected-region deletion**: Quickly remove all annotations of the same label by color.
- **Mask export**: Save annotation results as RGB mask images with a black background.

## Requirements

- Windows 10 / 11 (x64)

## Quick Start

### For Users

Download the latest installer from the [Releases](../../releases) page, run it, and follow the installation wizard.

### For Developers

```bash
# Node dependencies (Electron client)
pnpm install

# Python dependencies (mask_core.py / pair_change_viewer.py)
pip install -r requirements.txt

# Start the Electron app
pnpm start
```

### Build

```bash
# Build the Windows NSIS installer
pnpm build

# Output directory: release/
```

### Tests

```bash
# Electron unit tests
pnpm test

# Smoke tests
pnpm test:smoke
```

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| A / Left Arrow | Previous image |
| D / Right Arrow | Next image |
| Space / Tab | Switch between temporal phases |
| B | Blink between A and B |
| V | Side-by-side comparison |
| X | Swap the A and B files |
| S | Show / hide the mask |
| C | Label manager |
| Q | Colored polygon annotation |
| E | Delete annotations |
| F | AI-assisted selection |
| Delete | Move to deleted_pairs |
| Shift+Delete | Permanently delete |
| U / Ctrl+Z | Undo deletion |
| R / 0 | Reset the view |
| + / - / Mouse wheel | Zoom |
| Middle-button drag | Pan |
| Enter | Confirm annotation |
| Backspace | Undo the last point |
| Esc | Cancel the current operation |

## Mask Format

- Label colors are written directly into mask files as RGB values.
- Unlabeled background is always pure black, `(0, 0, 0)`.
- Red outlines in the interface are for viewing only and are not written to mask files.
- Label information is stored in `mask_labels.json` beside the application; if the installation directory is not writable, it safely falls back to the user configuration directory.

## License

MIT License - see [LICENSE](LICENSE) for details.
