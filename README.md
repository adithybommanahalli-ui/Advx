# ADVX

> A portable, editable video-composition package format with a browser player/editor and a small Node.js core.

ADVX is an experimental media composition format designed to package a video together with structured scene metadata, editable properties, and embedded fonts inside a single `.advx` file.

The project provides both sides of the format:

- a **Node.js core** for creating, reading, validating, and exporting ADVX packages
- a **browser-side React player/editor** that can load a package, inspect editable elements, modify values, and export an updated `.advx` package

The format is intentionally simple and deterministic: the package is a ZIP container with a small set of well-defined JSON files and binary assets.

---

## Illustrated walkthrough

[![Edit a video composition and keep it editable](docs/walkthrough.gif)](https://raw.githubusercontent.com/adithybommanahalli-ui/Advx/main/docs/walkthrough.mp4)

[Download the 12-second video with sound (MP4)](https://raw.githubusercontent.com/adithybommanahalli-ui/Advx/main/docs/walkthrough.mp4)

## Why ADVX?

Traditional video files are good at storing rendered media, but they do not preserve the editable structure of a composition.

ADVX explores a different model:

```text
Rendered Video
     +
Scene Structure
     +
Editable Properties
     +
Embedded Fonts
     ↓
   .ADVX package
```

Instead of treating a video as a final, immutable output, ADVX stores enough structured information for compatible software to reopen the composition and modify supported properties without rebuilding the entire project from scratch.

This makes the format useful for experiments involving:

- lightweight video templates
- reusable promotional compositions
- editable social-media video packages
- browser-based video customization
- portable motion-graphics templates
- automated video generation pipelines

---

## Core Design

An `.advx` package is a **STORE-only ZIP archive** containing structured metadata and binary assets.

A typical package looks like this:

```text
example.advx
├── scene.json
├── editable.json
├── values.json
├── assets/
│   └── video.mp4
└── fonts/
    ├── Inter.ttf
    └── Roboto.ttf
```

### `scene.json`

Defines the composition itself:

- duration
- base video layer
- composition elements
- element IDs
- active time ranges
- positions
- z-order
- embedded font mapping

### `editable.json`

Defines **what can be edited** for each element.

This acts as the schema layer and can describe property types, constraints, and enum options such as available fonts.

### `values.json`

Contains the **current values** for each editable property.

Keeping schema and values separate allows an ADVX-compatible editor to determine both what is allowed and what is currently selected.

---

## Architecture

```text
                     ┌──────────────────────────────┐
                     │          .advx file           │
                     │                              │
                     │  scene.json                  │
                     │  editable.json               │
                     │  values.json                 │
                     │  video + fonts               │
                     └──────────────┬───────────────┘
                                    │
                  ┌─────────────────┴─────────────────┐
                  │                                   │
                  ▼                                   ▼
       ┌────────────────────┐              ┌────────────────────┐
       │   Node.js Core     │              │ Browser Player/Edit│
       │                    │              │                    │
       │ ZIP reader/writer  │              │ React UI            │
       │ Parser             │              │ ZIP reader/writer   │
       │ Validator          │              │ Validation          │
       │ Export tooling     │              │ Editing / export    │
       └─────────┬──────────┘              └──────────┬─────────┘
                 │                                    │
                 ▼                                    ▼
          CLI / automation                     Browser experience
                 │
                 ▼
              MP4 export
```

The browser implementation mirrors important pieces of the core format logic so a package can be handled without requiring a Node.js runtime inside the browser sandbox.

---

## Key Features

### Structured composition format

The format separates scene structure, editable schema, and current values instead of packing everything into one opaque blob.

### Stable element identity

Elements are referenced by explicit IDs. Editing and selection are therefore based on logical element identity instead of DOM position or array order.

### Time-aware elements

Every scene element can define an `activeRange`, allowing overlays to exist only during a specific portion of the composition.

### Editable schemas

The `editable.json` layer defines the properties that an editor may expose, making the format suitable for reusable templates.

### Font embedding and validation

The parser verifies that font families referenced by editable schemas or actual values are declared in `scene.fonts`. This prevents compositions from silently depending on fonts that were never packaged.

### Package integrity validation

ADVX validates:

- required package entries
- positive composition duration
- video base-layer metadata
- element IDs
- duplicate IDs
- active ranges
- element positions
- scene/editable/value ID consistency
- orphaned schema/value entries
- font references
- binary asset references

Malformed packages are rejected instead of being loaded into a guessed state.

### Browser editing and export

The React player can load a real `.advx`, maintain edited state, and reconstruct a new package from the edited values and original binary assets.

### MP4 export tooling

The Node-side export script can render an ADVX package to an MP4 using FFmpeg/FFprobe-based processing.

---

## Project Structure

```text
Advx/
├── src/
│   ├── parser.js             # ADVX package loading + validation
│   ├── validate.js           # Property/schema validation helpers
│   └── zip.js                # Minimal STORE-only ZIP reader/writer
│
├── player/
│   └── advx-player.jsx       # Browser React player/editor
│
├── scripts/
│   ├── pack.js               # Build a sample .advx package
│   └── export.js             # Export ADVX to MP4 using FFmpeg
│
├── tests/
│   ├── test-parser.js        # Parser tests
│   ├── test-zip.js           # ZIP round-trip tests
│   └── test-validate.js      # Schema validation tests
│
├── samples/
│   ├── sample-export.mp4     # Example rendered output
│   └── export-contact-sheet.png
│
└── README.md
```

---

## Validation Model

The parser follows a strict validation pipeline before producing a normalized composition object.

```text
Input
  │
  ├── .advx ZIP
  │      ↓
  │   extract required files
  │
  └── structured object
         ↓
   scene / editable / values
         ↓
   structural validation
         ↓
   element ID validation
         ↓
   range + position validation
         ↓
   schema/value consistency
         ↓
   font integrity validation
         ↓
      Validated
      composition
```

The normalized output exposes the composition duration, base layer, embedded fonts, binary assets, and fully resolved editable elements.

---

## Browser and Node Implementations

ADVX intentionally has two implementations of the core container operations.

### Node.js

`src/zip.js` provides a small dependency-free ZIP reader/writer for STORE entries.

### Browser

`player/advx-player.jsx` contains browser-compatible versions of the ZIP reader/writer and parser so the editor can work without importing the Node-specific modules.

This duplication is deliberate for the current runtime constraints. The container format is kept behind the parser interface, so a future implementation can replace the minimal ZIP code with a general-purpose ZIP library without changing the higher-level validation model.

---

## Current ZIP Limitation

The current ZIP implementation supports **STORE / uncompressed entries only**.

That means:

- ADVX packages produced by the included writer are supported.
- Other STORE-only ZIP archives can be read.
- Deflate-compressed ZIP entries are intentionally rejected.

This is a current implementation constraint, not a requirement of the ADVX concept itself.

A production implementation could replace the minimal ZIP layer with a standard ZIP library such as JSZip or another compatible implementation while preserving the same parser and validation interfaces.

---

## Getting Started

### Prerequisites

- Node.js 18+
- FFmpeg + FFprobe for MP4 export
- A browser/React environment for the editor component

### Clone the repository

```bash
git clone https://github.com/adithybommanahalli-ui/Advx.git
cd Advx
```

### Build the sample package

```bash
node scripts/pack.js
```

The [packer](scripts/pack.js) combines [the sample video](samples/sample-export.mp4) with three font files and writes `sample-ad.advx` in the repository root. It reads `DejaVuSans-Bold.ttf`, `DejaVuSansMono-Bold.ttf` and `DejaVuSerif-Bold.ttf` from `/usr/share/fonts/truetype/dejavu/`. If your fonts live elsewhere, adjust those paths in the script before running it.

### Export an ADVX package to MP4

```bash
node scripts/export.js sample-ad.advx output.mp4
```

FFmpeg and FFprobe must be available on your `PATH`.

### Run tests

```bash
node tests/test-validate.js
node tests/test-zip.js
node tests/test-parser.js
```

---

## Example Package Flow

```text
1. Create composition metadata
        ↓
2. Define editable properties
        ↓
3. Set current values
        ↓
4. Embed video + fonts
        ↓
5. Package as .advx
        ↓
6. Load into browser editor
        ↓
7. Validate composition
        ↓
8. Edit supported values
        ↓
9. Export updated .advx
        ↓
10. Render final MP4 when required
```

The important distinction is that **ADVX is the editable composition package**, while **MP4 is the rendered delivery format**.

---

## Example Data Model

A simplified composition can look like:

```json
{
  "scene": {
    "duration": 10,
    "baseLayer": {
      "type": "video",
      "src": "assets/video.mp4"
    },
    "fonts": {
      "Inter": "fonts/Inter.ttf"
    },
    "elements": [
      {
        "id": "title-01",
        "type": "text",
        "activeRange": [0, 5],
        "position": {
          "xPct": 50,
          "yPct": 40
        },
        "zOrder": 1
      }
    ]
  },
  "editable": {
    "title-01": {
      "properties": {
        "content": {
          "type": "string"
        },
        "fontFamily": {
          "type": "enum",
          "options": ["Inter"]
        }
      }
    }
  },
  "values": {
    "title-01": {
      "content": "Hello ADVX",
      "fontFamily": "Inter"
    }
  }
}
```

The exact schema is evolving, but the core principle remains the same: **scene structure, editable capabilities, and current values stay separate**.

---

## Design Principles

ADVX is being developed around a few simple principles:

**Portable** — everything required for an editable composition should travel with the package.

**Deterministic** — the same package should describe the same composition structure regardless of which compatible player opens it.

**Explicit** — validation should fail loudly instead of silently guessing missing state.

**Extensible** — new editable properties and element types should be addable without redesigning the whole container.

**Runtime-friendly** — the format should remain practical for browser-based tooling as well as Node.js automation.

---

## Roadmap

Planned directions for the project include:

- full video decoding and compositing in the browser player
- richer text and animation editing
- broader element types
- support for compressed ZIP entries
- stronger schema versioning
- package-level metadata and compatibility declarations
- better import/export tooling
- browser-side MP4 rendering or a hosted rendering service
- larger automated test coverage and conformance fixtures
- formal ADVX format specification

---

## Project Status

ADVX is an **experimental, actively evolving format and tooling project**.

The package parser, validation model, ZIP container, browser-side package handling, and export tooling form the current foundation. The complete browser compositor/rendering pipeline is still being developed.

The format should therefore be treated as a project-specific experimental specification rather than a finalized industry standard.

---

## Contributing

Contributions and ideas are welcome, especially around:

- format design
- validation rules
- interoperability
- rendering architecture
- test coverage
- browser performance
- packaging and export workflows

Before making substantial format changes, keep compatibility and schema evolution in mind so existing ADVX packages remain understandable.

---

## Project links

GitHub: [@adithybommanahalli-ui](https://github.com/adithybommanahalli-ui)

Repository: [ADVX](https://github.com/adithybommanahalli-ui/Advx)

---

## License

No license is currently declared for this repository. Until a license is added, the source should be treated as **all rights reserved** and should not be assumed to be freely reusable or redistributable.

## Author

Aditya Basavaraj
