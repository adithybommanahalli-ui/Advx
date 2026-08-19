// ---------------------------------------------------------------------------
// ADVX PACKAGER — builds a real .advx zip from the sample composition.
//
// scene.fonts is new: a structural (not editable) map of logical font keys
// to font file paths inside the package. editable.json's fontFamily options
// now reference these keys, not display names — the package carries
// everything it needs to render text correctly, matching the standing
// "editable nodes need full embedded fonts" principle. The specific files
// embedded here are DejaVu Sans/Mono/Serif (open-licensed, already present
// on this machine) substituting for the original Inter/Space Grotesk/IBM
// Plex Mono/Georgia choices — this sandbox has no network path to fetch the
// actual webfont files. The embedding *mechanism* is real; swapping in the
// real typefaces later is a data change (different .ttf bytes), not an
// architecture change.
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");
const { writeZip } = require("../src/zip");

const scene = {
  version: "0.2",
  duration: 15,
  baseLayer: { type: "video", src: "assets/video.mp4" },
  fonts: {
    sans: "fonts/sans.ttf",
    mono: "fonts/mono.ttf",
    serif: "fonts/serif.ttf",
  },
  elements: [
    { id: "text_4f2a", type: "text", activeRange: [0, 15], position: { xPct: 50, yPct: 58 }, zOrder: 1 },
    { id: "text_9c31", type: "text", activeRange: [0, 8], position: { xPct: 50, yPct: 30 }, zOrder: 2 },
    { id: "text_1e07", type: "text", activeRange: [8, 15], position: { xPct: 50, yPct: 80 }, zOrder: 2 },
  ],
};

const fontProps = { type: "enum", options: ["sans", "mono", "serif"] };

const editable = {
  text_4f2a: { properties: { content: { type: "string", maxLength: 24 }, fontFamily: fontProps, fontSize: { type: "number", min: 12, max: 96 }, color: { type: "color" }, animation: { type: "enum", options: ["Fade", "Blur", "Zoom"] } } },
  text_9c31: { properties: { content: { type: "string", maxLength: 24 }, fontFamily: fontProps, fontSize: { type: "number", min: 12, max: 96 }, color: { type: "color" }, animation: { type: "enum", options: ["Fade", "Blur", "Zoom"] } } },
  text_1e07: { properties: { content: { type: "string", maxLength: 40 }, fontFamily: fontProps, fontSize: { type: "number", min: 12, max: 96 }, color: { type: "color" }, animation: { type: "enum", options: ["Fade", "Blur", "Zoom"] } } },
};

const values = {
  text_4f2a: { content: "₹500", fontFamily: "sans", fontSize: 56, color: "#FFFFFF", animation: "Fade" },
  text_9c31: { content: "50% OFF", fontFamily: "sans", fontSize: 28, color: "#E8A33D", animation: "Zoom" },
  // Blur, deliberately, to exercise the real blur export path end-to-end.
  text_1e07: { content: "Limited Time Offer", fontFamily: "serif", fontSize: 22, color: "#8B8F99", animation: "Blur" },
};

// Resolve paths relative to this script's location so pack.js works
// correctly from any working directory.
const root = path.resolve(__dirname, "..");

const entries = [
  { name: "scene.json", data: Buffer.from(JSON.stringify(scene)) },
  { name: "editable.json", data: Buffer.from(JSON.stringify(editable)) },
  { name: "values.json", data: Buffer.from(JSON.stringify(values)) },
  { name: "assets/video.mp4", data: fs.readFileSync(path.join(root, "samples", "sample-export.mp4")) },
  { name: "fonts/sans.ttf", data: fs.readFileSync("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf") },
  { name: "fonts/mono.ttf", data: fs.readFileSync("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf") },
  { name: "fonts/serif.ttf", data: fs.readFileSync("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf") },
];

const zipBuf = writeZip(entries);
const outPath = path.join(root, "sample-ad.advx");
fs.writeFileSync(outPath, zipBuf);
console.log(`Wrote ${outPath} (${zipBuf.length} bytes, ${entries.length} entries)`);
entries.forEach((e) => console.log(`  - ${e.name} (${e.data.length} bytes)`));
