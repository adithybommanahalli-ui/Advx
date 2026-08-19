# ADVX

ADVX is an ad composition format — a `.advx` package (a STORE-only ZIP) containing `scene.json`, `editable.json`, `values.json`, embedded fonts, and a base video. This repo holds the core Node.js tooling and browser-side React player.

## Project structure

```
advx/
├── sample-ad.advx              ← generated sample package (built by scripts/pack.js)
│
├── src/                        ← core Node.js library
│   ├── zip.js                  STORE-only ZIP reader + writer (no external deps)
│   ├── validate.js             schema-driven property validator
│   └── parser.js               ADVX package parser + validator (uses zip.js)
│
├── scripts/
│   ├── pack.js                 builds sample-ad.advx from local assets
│   └── export.js               renders an .advx package to MP4 via ffmpeg
│
├── tests/
│   ├── test-parser.js          10 parser tests (plain-object + real ZIP round-trip)
│   ├── test-zip.js             ZIP read/write round-trip tests
│   ├── test-validate.js        5 schema validation tests
│   └── fixtures/
│       └── sample-ad.advx.json plain-object fixture for test-parser tests 1–7
│
├── player/
│   └── advx-player.jsx         self-contained React player + editor component
│
└── samples/
    ├── sample-export.mp4       sample rendered output
    └── export-contact-sheet.png contact sheet reference image
```

## Running

### Build the sample package
```bash
node scripts/pack.js
```
Requires DejaVu fonts at `/usr/share/fonts/truetype/dejavu/` (Linux).

### Export to MP4
```bash
node scripts/export.js sample-ad.advx output.mp4
```
Requires `ffmpeg` and `ffprobe` on PATH.

### Run tests
```bash
node tests/test-validate.js
node tests/test-zip.js
node tests/test-parser.js
```

## Format overview

A `.advx` file is a STORE (uncompressed) ZIP containing:

| Entry | Description |
|-------|-------------|
| `scene.json` | Duration, base video path, font map, element array |
| `editable.json` | Per-element schema (property types, constraints, enum options) |
| `values.json` | Current values for each editable property |
| `assets/video.mp4` | Base video layer |
| `fonts/*.ttf` | Embedded font files keyed by logical name |
