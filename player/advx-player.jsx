import React, { useState, useRef, useEffect, useCallback } from "react";
import { Play, Pause, Download, Minus, Square, X, Type, AlertTriangle } from "lucide-react";

// ---------------------------------------------------------------------------
// PHASE 1+2 SCOPE
// App shell + real ADVX parsing. The canvas is still a placeholder standing
// in for the real video + DOM-overlay compositor built in Phase 3 — no video
// asset is decoded or drawn yet, only the overlay elements a parsed .advx
// file actually declares.
//
// What IS real here and will carry forward unchanged:
//  - element identity (stable IDs, never regenerated)
//  - the active-range gate (element visible only if playhead is in range)
//  - the draft -> single atomic commit editing model
//  - selection via element ID, not DOM position
//  - the parser's validation: a malformed or ID-mismatched file is refused,
//    never silently loaded into a guessed state
// ---------------------------------------------------------------------------

// --- ADVX PARSER (mirrors advx-core/parser.js) -----------------------------
// Two container formats are now supported:
//  1. A real .advx ZIP (STORE-only entries — see zip.js on the Node side;
//     this is the browser-side mirror of that same reader, since no zip
//     library is on this artifact sandbox's whitelist). Carries embedded
//     fonts and a real video asset as separate entries.
//  2. A plain {scene, editable, values} JS object — kept for the lightweight
//     bundled sample below, which embeds its (small) video inline and uses
//     Google Fonts rather than package-embedded fonts. Both paths funnel
//     through the same validation.
function isZipBuffer(bytes) {
  return bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK"
}

// --- ZIP WRITER (browser mirror of advx-core/zip.js's writeZip) -----------
// Needed for "export the current edited composition": we reconstruct a real
// .advx from in-memory state (edited values + the original video/font bytes
// still held from load) and hand the user a real downloadable package,
// rather than pretending edits and export are connected when they aren't.
function crc32Browser(bytes) {
  let table = crc32Browser.table;
  if (!table) {
    table = crc32Browser.table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function writeZipBrowser(entries) {
  const chunks = [];
  const centralChunks = [];
  let offset = 0;
  const enc = new TextEncoder();

  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const dataBytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const crc = crc32Browser(dataBytes);

    const local = new DataView(new ArrayBuffer(30 + nameBytes.length));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, 0, true);
    local.setUint16(12, 0, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, dataBytes.length, true);
    local.setUint32(22, dataBytes.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    const localBytes = new Uint8Array(local.buffer);
    localBytes.set(nameBytes, 30);

    chunks.push(localBytes, dataBytes);

    const central = new DataView(new ArrayBuffer(46 + nameBytes.length));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0, true);
    central.setUint16(10, 0, true);
    central.setUint16(12, 0, true);
    central.setUint16(14, 0, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, dataBytes.length, true);
    central.setUint32(24, dataBytes.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint16(30, 0, true);
    central.setUint16(32, 0, true);
    central.setUint16(34, 0, true);
    central.setUint16(36, 0, true);
    central.setUint32(38, 0, true);
    central.setUint32(42, offset, true);
    const centralBytes = new Uint8Array(central.buffer);
    centralBytes.set(nameBytes, 46);
    centralChunks.push(centralBytes);

    offset += localBytes.length + dataBytes.length;
  }

  const centralStart = offset;
  const centralTotalLen = centralChunks.reduce((s, c) => s + c.length, 0);

  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(4, 0, true);
  eocd.setUint16(6, 0, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, centralTotalLen, true);
  eocd.setUint32(16, centralStart, true);
  eocd.setUint16(20, 0, true);

  const all = [...chunks, ...centralChunks, new Uint8Array(eocd.buffer)];
  const totalLen = all.reduce((s, c) => s + c.length, 0);
  const result = new Uint8Array(totalLen);
  let p = 0;
  for (const chunk of all) {
    result.set(chunk, p);
    p += chunk.length;
  }
  return result;
}

// Pure-JS ZIP reader, STORE (uncompressed) entries only — same limitation
// and same reason as the Node-side version: this can only read zips that
// were themselves written uncompressed (by our own pack.js, or any tool
// told not to compress). A general deflate-compressed zip will throw here.
function readZipBrowser(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error("Not a valid ZIP file (no End Of Central Directory record found).");

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralStart = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder("utf-8");

  const result = {};
  let ptr = centralStart;
  for (let i = 0; i < entryCount; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) throw new Error("Corrupt ZIP central directory entry.");
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));

    if (method !== 0) {
      throw new Error(`Entry "${name}" uses compression method ${method}, not STORE — this reader only supports uncompressed ZIP entries.`);
    }

    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    result[name] = bytes.subarray(dataStart, dataStart + compSize);

    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return result;
}

// Normalizes either input into { scene, editable, values, fontBytes, videoBytes, isZip }
function loadRawContainer(input) {
  if (input instanceof ArrayBuffer) {
    const bytes = new Uint8Array(input);
    if (!isZipBuffer(bytes)) {
      // Not a zip — try it as UTF-8 JSON text (legacy single-file container).
      const text = new TextDecoder("utf-8").decode(bytes);
      const obj = JSON.parse(text);
      return { scene: obj.scene, editable: obj.editable, values: obj.values, fontBytes: {}, videoBytes: null, isZip: false };
    }
    const files = readZipBrowser(input);
    const need = ["scene.json", "editable.json", "values.json"];
    for (const n of need) {
      if (!files[n]) throw new Error(`ZIP is missing required entry "${n}".`);
    }
    const decoder = new TextDecoder("utf-8");
    const scene = JSON.parse(decoder.decode(files["scene.json"]));
    const editable = JSON.parse(decoder.decode(files["editable.json"]));
    const values = JSON.parse(decoder.decode(files["values.json"]));

    const fontBytes = {};
    if (scene.fonts) {
      for (const [key, filePath] of Object.entries(scene.fonts)) {
        if (files[filePath]) fontBytes[key] = files[filePath];
      }
    }
    const videoBytes = scene.baseLayer && files[scene.baseLayer.src] ? files[scene.baseLayer.src] : null;

    return { scene, editable, values, fontBytes, videoBytes, isZip: true };
  }

  // Plain object container (the bundled lightweight sample)
  return { scene: input.scene, editable: input.editable, values: input.values, fontBytes: {}, videoBytes: null, isZip: false };
}

function parseADVX(input) {
  const errors = [];
  let scene, editable, values, fontBytes, videoBytes, isZip;

  try {
    ({ scene, editable, values, fontBytes, videoBytes, isZip } = loadRawContainer(input));
  } catch (e) {
    return { ok: false, errors: [e.message] };
  }

  if (!scene) errors.push("Missing scene section.");
  if (!editable) errors.push("Missing editable section.");
  if (!values) errors.push("Missing values section.");
  if (errors.length) return { ok: false, errors };

  if (typeof scene.duration !== "number" || scene.duration <= 0) {
    errors.push("scene.duration must be a positive number.");
  }
  if (!scene.baseLayer || scene.baseLayer.type !== "video" || !scene.baseLayer.src) {
    errors.push("scene.baseLayer must declare a video base layer with a src.");
  }
  if (isZip && scene.baseLayer && !videoBytes) {
    errors.push(`scene.baseLayer.src ("${scene.baseLayer.src}") does not match any entry in the ZIP.`);
  }

  if (!Array.isArray(scene.elements) || scene.elements.length === 0) {
    errors.push("scene.elements must be a non-empty array.");
    return { ok: false, errors };
  }

  const sceneIds = new Set();
  const seen = new Set();
  for (const el of scene.elements) {
    if (!el.id || typeof el.id !== "string") {
      errors.push(`Element missing a valid string id.`);
      continue;
    }
    if (seen.has(el.id)) {
      errors.push(`Duplicate element id: "${el.id}"`);
      continue;
    }
    seen.add(el.id);
    sceneIds.add(el.id);

    const range = el.activeRange;
    if (!Array.isArray(range) || range.length !== 2 || range[0] >= range[1]) {
      errors.push(`Element "${el.id}" has an invalid activeRange.`);
    } else if (range[0] < 0 || range[1] > scene.duration) {
      errors.push(`Element "${el.id}" activeRange [${range[0]}, ${range[1]}] falls outside duration (${scene.duration}s).`);
    }
    if (!el.position || typeof el.position.xPct !== "number" || typeof el.position.yPct !== "number") {
      errors.push(`Element "${el.id}" is missing a valid position.`);
    }
  }

  const editableIds = new Set(Object.keys(editable));
  const valueIds = new Set(Object.keys(values));
  for (const id of sceneIds) {
    if (!editableIds.has(id)) errors.push(`Element "${id}" has no entry in editable section.`);
    if (!valueIds.has(id)) errors.push(`Element "${id}" has no entry in values section.`);
  }
  for (const id of editableIds) if (!sceneIds.has(id)) errors.push(`Orphaned editable entry "${id}" (no matching scene element).`);
  for (const id of valueIds) if (!sceneIds.has(id)) errors.push(`Orphaned values entry "${id}" (no matching scene element).`);

  // Font-embedding integrity — same enforcement as the Node parser: every
  // fontFamily an element's schema can offer, and every fontFamily any
  // element actually uses, must resolve to a key in scene.fonts.
  if (scene.fonts) {
    const declaredFonts = new Set(Object.keys(scene.fonts));
    for (const id of sceneIds) {
      const fontProp = editable[id]?.properties?.fontFamily;
      if (fontProp?.type === "enum") {
        for (const opt of fontProp.options) {
          if (!declaredFonts.has(opt)) errors.push(`Element "${id}" offers fontFamily option "${opt}" but scene.fonts does not declare it.`);
        }
      }
      const usedFont = values[id]?.fontFamily;
      if (usedFont && !declaredFonts.has(usedFont)) {
        errors.push(`Element "${id}" uses fontFamily "${usedFont}" which is not embedded in scene.fonts.`);
      }
    }
  }

  if (errors.length) return { ok: false, errors };

  const elements = scene.elements.map((el) => {
    const v = values[el.id];
    return {
      id: el.id,
      type: el.type,
      activeRange: el.activeRange,
      position: el.position,
      zOrder: el.zOrder ?? 0,
      content: v.content,
      style: { fontFamily: v.fontFamily, fontSize: v.fontSize, color: v.color },
      animation: v.animation,
      schema: editable[el.id],
    };
  });

  return {
    ok: true,
    duration: scene.duration,
    baseLayer: scene.baseLayer,
    fonts: scene.fonts || {},
    fontBytes,
    videoBytes,
    elements,
  };
}

const SAMPLE_VIDEO_SRC = "data:video/mp4;base64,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";

const SAMPLE_ADVX = {
  scene: {
    version: "0.1",
    duration: 15,
    baseLayer: { type: "video", src: SAMPLE_VIDEO_SRC },
    elements: [
      { id: "text_4f2a", type: "text", activeRange: [0, 15], position: { xPct: 50, yPct: 58 }, zOrder: 1 },
      { id: "text_9c31", type: "text", activeRange: [0, 8], position: { xPct: 50, yPct: 30 }, zOrder: 2 },
      { id: "text_1e07", type: "text", activeRange: [8, 15], position: { xPct: 50, yPct: 80 }, zOrder: 2 },
    ],
  },
  editable: {
    text_4f2a: { properties: { content: { type: "string", maxLength: 24 }, fontFamily: { type: "enum", options: ["Inter", "Space Grotesk", "IBM Plex Mono", "Georgia"] }, fontSize: { type: "number", min: 12, max: 96 }, color: { type: "color" }, animation: { type: "enum", options: ["Fade", "Blur", "Zoom"] } } },
    text_9c31: { properties: { content: { type: "string", maxLength: 24 }, fontFamily: { type: "enum", options: ["Inter", "Space Grotesk", "IBM Plex Mono", "Georgia"] }, fontSize: { type: "number", min: 12, max: 96 }, color: { type: "color" }, animation: { type: "enum", options: ["Fade", "Blur", "Zoom"] } } },
    text_1e07: { properties: { content: { type: "string", maxLength: 40 }, fontFamily: { type: "enum", options: ["Inter", "Space Grotesk", "IBM Plex Mono", "Georgia"] }, fontSize: { type: "number", min: 12, max: 96 }, color: { type: "color" }, animation: { type: "enum", options: ["Fade", "Blur", "Zoom"] } } },
  },
  values: {
    text_4f2a: { content: "₹500", fontFamily: "Inter", fontSize: 56, color: "#FFFFFF", animation: "Fade" },
    text_9c31: { content: "50% OFF", fontFamily: "Space Grotesk", fontSize: 28, color: "#E8A33D", animation: "Zoom" },
    text_1e07: { content: "Limited Time Offer", fontFamily: "Inter", fontSize: 22, color: "#8B8F99", animation: "Fade" },
  },
};

const TOKENS = {
  bg: "#121317",
  panel: "#1B1D23",
  panelRaised: "#22252C",
  hairline: "#2C2F38",
  text: "#ECEDEF",
  textDim: "#8B8F99",
  textFaint: "#565A66",
  accent: "#E8A33D",
  accentDim: "#8A6A34",
  canvas: "#0A0B0D",
};

// Schema-driven property validation — mirrors advx-core/validate.js.
// editable.json's per-element schema is the single source of truth for
// constraints; the panel below reads options/min/max/maxLength from it
// instead of hardcoding them, so a stricter or looser .advx file changes
// panel behavior with zero code changes here.
function validatePropertyValue(propSchema, value) {
  if (!propSchema) return null;
  switch (propSchema.type) {
    case "string":
      if (typeof value !== "string") return "must be text";
      if (propSchema.maxLength && value.length > propSchema.maxLength)
        return `must be \u2264 ${propSchema.maxLength} chars`;
      return null;
    case "number":
      if (typeof value !== "number" || Number.isNaN(value)) return "must be a number";
      if (propSchema.min != null && value < propSchema.min) return `must be \u2265 ${propSchema.min}`;
      if (propSchema.max != null && value > propSchema.max) return `must be \u2264 ${propSchema.max}`;
      return null;
    case "enum":
      if (!propSchema.options.includes(value)) return `must be one of ${propSchema.options.join(", ")}`;
      return null;
    case "color":
      if (!/^#[0-9A-Fa-f]{6}$/.test(value)) return "must be a hex color";
      return null;
    default:
      return null;
  }
}

// Real .advx packages embed fonts under logical keys (sans/mono/serif) —
// these are DejaVu Sans/Mono/Serif, substituted for Inter/Space
// Grotesk/IBM Plex Mono/Georgia because this build environment has no
// network path to fetch the actual webfont files. The label says so
// honestly rather than pretending; swapping in the real files later is a
// packaging change (different .ttf bytes under the same key), not a code
// change here.
const FONT_DISPLAY_NAMES = {
  sans: "Sans (embedded, DejaVu)",
  mono: "Mono (embedded, DejaVu)",
  serif: "Serif (embedded, DejaVu)",
};

function validateDraft(draft) {
  const props = draft.schema?.properties || {};
  const errors = {};
  const check = (key, value) => {
    const err = validatePropertyValue(props[key], value);
    if (err) errors[key] = err;
  };
  if (props.content) check("content", draft.content);
  if (props.fontFamily) check("fontFamily", draft.style.fontFamily);
  if (props.fontSize) check("fontSize", draft.style.fontSize);
  if (props.color) check("color", draft.style.color);
  if (props.animation) check("animation", draft.animation);
  return errors;
}

function fmtTime(t) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60)
    .toString()
    .padStart(2, "0");
  return `${m}:${s}`;
}

// --- Animation presets ------------------------------------------------------
// Entering/exiting ramps live INSIDE the declared activeRange — the first
// and last ANIM_DURATION seconds of the range — not extended past it. The
// activeRange gate (Phase 1) says an element is active exactly within
// [start, end); animation must not quietly stretch visibility past that
// contract just to fake a smoother exit. For very short ranges the ramp
// window shrinks to half the range so enter/exit don't overlap.
const ANIM_DURATION = 0.4; // seconds, matches the ~400ms feel from the original spec

function computeVisualStyle(el, playhead, forceFull) {
  const [start, end] = el.activeRange;
  const window = Math.min(ANIM_DURATION, (end - start) / 2);

  let v = 1; // 0 = fully hidden, 1 = fully shown
  if (!forceFull && window > 0) {
    const sinceStart = playhead - start;
    const untilEnd = end - playhead;
    if (sinceStart < window) v = Math.max(0, Math.min(1, sinceStart / window));
    else if (untilEnd < window) v = Math.max(0, Math.min(1, untilEnd / window));
  }

  switch (el.animation) {
    case "Fade":
      return { opacity: v, transform: "scale(1)", filter: "none" };
    case "Blur":
      return { opacity: v, transform: "scale(1)", filter: `blur(${(1 - v) * 10}px)` };
    case "Zoom":
      return { opacity: v, transform: `scale(${0.6 + 0.4 * v})`, filter: "none" };
    default:
      return { opacity: 1, transform: "scale(1)", filter: "none" };
  }
}

export default function ADVXPlayer() {
  const [appState, setAppState] = useState("empty"); // 'empty' | 'playback'
  const [elements, setElements] = useState([]);
  const [duration, setDuration] = useState(0); // scene.json's declared duration
  const [baseLayer, setBaseLayer] = useState(null);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [parseErrors, setParseErrors] = useState(null);
  const [durationWarning, setDurationWarning] = useState(null);
  const [isLoadingAssets, setIsLoadingAssets] = useState(false);
  const [packageAssets, setPackageAssets] = useState(null);
  const fileInputRef = useRef(null);
  const videoRef = useRef(null);

  const [selectedId, setSelectedId] = useState(null); // element under cursor
  const [editingId, setEditingId] = useState(null); // element panel is open for
  const [draft, setDraft] = useState(null); // scoped edit buffer

  const rafRef = useRef(null);

  // Master clock: rAF reading video.currentTime directly, every frame.
  // Deliberately NOT driven by the video's 'timeupdate' event — that fires
  // at ~4Hz in browsers, too coarse for smooth overlay animation sync later.
  // The video element is now the single source of truth for playback time;
  // React state is a read-out of it, not an independent clock.
  useEffect(() => {
    if (!isPlaying) return;
    const tick = () => {
      const v = videoRef.current;
      if (v) setPlayhead(v.currentTime);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [isPlaying]);

  // Central load path: any way of getting a container object (dropped file,
  // picked file, or the bundled sample) funnels through here, through the
  // parser, and either transitions to playback or surfaces errors — never
  // both, never a partial/guessed load. Async because a real .advx ZIP
  // needs its embedded fonts registered (FontFace.load()) before playback
  // starts, to avoid a flash of fallback-font text.
  const loadContainer = useCallback(async (input) => {
    const result = parseADVX(input);
    if (!result.ok) {
      setParseErrors(result.errors);
      return;
    }

    let resolvedBaseLayer = result.baseLayer;

    if (result.videoBytes) {
      // ZIP path: the video is raw bytes extracted from the package, not a
      // ready-to-use src — turn it into a Blob URL the <video> tag can play.
      const blob = new Blob([result.videoBytes], { type: "video/mp4" });
      resolvedBaseLayer = { ...result.baseLayer, src: URL.createObjectURL(blob) };
    }

    if (result.fontBytes && Object.keys(result.fontBytes).length > 0) {
      // Register every embedded font under its logical key (e.g. "sans") as
      // an actual browser FontFace, loaded from the package's own bytes —
      // not from Google Fonts, not from whatever happens to be installed.
      // This is what closes the "editable nodes need full embedded fonts"
      // gap for real: the family name used in CSS is backed by bytes that
      // travel inside the .advx file itself.
      setIsLoadingAssets(true);
      try {
        await Promise.all(
          Object.entries(result.fontBytes).map(async ([key, bytes]) => {
            const fontBlob = new Blob([bytes], { type: "font/ttf" });
            const fontUrl = URL.createObjectURL(fontBlob);
            const face = new FontFace(key, `url(${fontUrl})`);
            await face.load();
            document.fonts.add(face);
          })
        );
      } catch (e) {
        setParseErrors([`Failed to load embedded fonts: ${e.message}`]);
        setIsLoadingAssets(false);
        return;
      }
      setIsLoadingAssets(false);
    }

    setParseErrors(null);
    setDurationWarning(null);
    setElements(result.elements);
    setDuration(result.duration);
    setBaseLayer(resolvedBaseLayer);
    // Retained only for real ZIP loads — this is what makes "export the
    // current edited composition" possible: the original video/font bytes
    // plus the package's logical baseLayer path, so a new .advx can be
    // reassembled from current (possibly edited) `elements` state without
    // needing to re-fetch or re-request anything.
    setPackageAssets(
      result.videoBytes
        ? {
            videoBytes: result.videoBytes,
            fontBytes: result.fontBytes,
            fonts: result.fonts,
            baseLayerPath: result.baseLayer.src,
          }
        : null
    );
    setAppState("playback");
    setPlayhead(0);
    setIsPlaying(false); // flips true once the video actually reports it can play
  }, []);

  const loadSample = useCallback(() => loadContainer(SAMPLE_ADVX), [loadContainer]);

  // Export: reassembles scene.json/editable.json/values.json from CURRENT
  // `elements` state (so any committed edits are included) plus the
  // original video/font bytes retained from load, into a real downloadable
  // .advx. This is the bridge between "editing is instant, in-browser" and
  // "export is a separate offline step" — the download IS the handoff
  // point; export.js (Node/ffmpeg) picks up from here to produce the MP4,
  // since no video encoder exists in this sandboxed tab.
  const exportEditedPackage = useCallback(() => {
    if (!packageAssets) {
      alert(
        "This composition was loaded from the lightweight bundled sample, which has no " +
          "re-packageable source bytes attached. Load a real .advx file to export it."
      );
      return;
    }

    const sceneElements = elements.map((el) => ({
      id: el.id,
      type: el.type,
      activeRange: el.activeRange,
      position: el.position,
      zOrder: el.zOrder,
    }));
    const scene = {
      version: "0.2",
      duration,
      baseLayer: { type: "video", src: packageAssets.baseLayerPath },
      fonts: packageAssets.fonts,
      elements: sceneElements,
    };
    const editable = Object.fromEntries(elements.map((el) => [el.id, el.schema]));
    const values = Object.fromEntries(
      elements.map((el) => [
        el.id,
        { content: el.content, fontFamily: el.style.fontFamily, fontSize: el.style.fontSize, color: el.style.color, animation: el.animation },
      ])
    );

    const enc = new TextEncoder();
    const entries = [
      { name: "scene.json", data: enc.encode(JSON.stringify(scene)) },
      { name: "editable.json", data: enc.encode(JSON.stringify(editable)) },
      { name: "values.json", data: enc.encode(JSON.stringify(values)) },
      { name: packageAssets.baseLayerPath, data: packageAssets.videoBytes },
      ...Object.entries(packageAssets.fonts).map(([key, filePath]) => ({
        name: filePath,
        data: packageAssets.fontBytes[key],
      })),
    ];

    const zipBytes = writeZipBrowser(entries);
    const blob = new Blob([zipBytes], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "edited.advx";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [packageAssets, elements, duration]);

  const loadFromFileObject = useCallback(
    (file) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        loadContainer(reader.result).catch((e) => setParseErrors([`Unexpected error loading file: ${e.message}`]));
      };
      reader.onerror = () => setParseErrors(["Could not read the dropped/selected file."]);
      reader.readAsArrayBuffer(file); // handles both real .advx ZIPs and legacy JSON text (parseADVX sniffs which)
    },
    [loadContainer]
  );

  // The declared scene.duration and the video file's own decoded duration
  // can disagree (encoder rounding is normal; a large gap means every
  // element's activeRange is timed against the wrong clock). Flag it,
  // don't silently trust either number.
  const handleLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    const diff = Math.abs(v.duration - duration);
    if (diff > 0.5) {
      setDurationWarning(
        `scene.json declares ${duration.toFixed(1)}s but the video file is ${v.duration.toFixed(1)}s — element timing may not match what's on screen.`
      );
    }
    v.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
  };

  // Muted is set both as a JSX attribute and imperatively — some browsers
  // only honor the DOM property at play()-time, not the initial attribute,
  // which silently blocks autoplay if skipped.
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = true;
  }, [baseLayer]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play();
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  };

  const seekTo = (t) => {
    const v = videoRef.current;
    const clamped = Math.max(0, Math.min(duration, t));
    if (v) v.currentTime = clamped;
    setPlayhead(clamped); // immediate UI feedback; next rAF tick reconfirms from the video
  };

  // Sort by zOrder so DOM stacking (and therefore hit-testing on overlap)
  // matches the declared layering, not array insertion order.
  const activeElements = elements
    .filter((el) => playhead >= el.activeRange[0] && playhead < el.activeRange[1])
    .sort((a, b) => a.zOrder - b.zOrder);

  const beginEdit = (id) => {
    const el = elements.find((e) => e.id === id);
    if (!el) return;
    videoRef.current?.pause();
    setIsPlaying(false);
    setDraft({ ...el, style: { ...el.style }, position: { ...el.position } });
    setEditingId(id);
  };

  const commitEdit = () => {
    if (Object.keys(validateDraft(draft)).length > 0) return; // guard even if Done was somehow triggered invalid
    setElements((prev) =>
      prev.map((e) => (e.id === editingId ? { ...draft } : e))
    );
    setEditingId(null);
    setDraft(null);
  };

  const discardEdit = () => {
    setEditingId(null);
    setDraft(null);
  };

  return (
    <div
      className="w-full h-screen flex flex-col overflow-hidden select-none"
      style={{
        background: TOKENS.bg,
        color: TOKENS.text,
        fontFamily: "Inter, sans-serif",
      }}
    >
      <link
        rel="stylesheet"
        href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Space+Grotesk:wght@500;600&family=IBM+Plex+Mono:wght@400;500&display=swap"
      />

      <TitleBar />

      {appState === "empty" && (
        <EmptyState
          dragOver={dragOver}
          setDragOver={setDragOver}
          onLoadSample={loadSample}
          onFileSelected={loadFromFileObject}
          parseErrors={parseErrors}
          fileInputRef={fileInputRef}
          isLoadingAssets={isLoadingAssets}
        />
      )}

      {appState === "playback" && (
        <div className="flex-1 flex overflow-hidden">
          <div className="flex-1 flex flex-col overflow-hidden">
            <Canvas
              videoRef={videoRef}
              baseLayer={baseLayer}
              onLoadedMetadata={handleLoadedMetadata}
              onEnded={() => setIsPlaying(false)}
              durationWarning={durationWarning}
              activeElements={activeElements}
              playhead={playhead}
              selectedId={selectedId}
              setSelectedId={setSelectedId}
              editingId={editingId}
              onEdit={beginEdit}
            />
            <Timeline
              playhead={playhead}
              duration={duration}
              elements={elements}
              isPlaying={isPlaying}
              onTogglePlay={togglePlay}
              onSeek={seekTo}
              locked={!!editingId}
              onExport={exportEditedPackage}
            />
          </div>

          {editingId && draft && (
            <EditPanel
              draft={draft}
              setDraft={setDraft}
              onDone={commitEdit}
              onDiscard={discardEdit}
            />
          )}
        </div>
      )}
    </div>
  );
}

function TitleBar() {
  return (
    <div
      className="h-9 flex items-center justify-between px-3 shrink-0"
      style={{ borderBottom: `1px solid ${TOKENS.hairline}`, background: TOKENS.panel }}
    >
      <span
        className="text-xs tracking-wide"
        style={{ fontFamily: "Space Grotesk, sans-serif", color: TOKENS.textDim }}
      >
        ADVX PLAYER
      </span>
      <div className="flex items-center gap-3" style={{ color: TOKENS.textFaint }}>
        <Minus size={13} />
        <Square size={11} />
        <X size={14} />
      </div>
    </div>
  );
}

function EmptyState({ dragOver, setDragOver, onLoadSample, onFileSelected, parseErrors, fileInputRef, isLoadingAssets }) {
  return (
    <div
      className="flex-1 flex flex-col items-center justify-center relative"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        onFileSelected(file);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".advx,.json"
        className="hidden"
        onChange={(e) => onFileSelected(e.target.files?.[0])}
      />

      {isLoadingAssets ? (
        <div className="flex flex-col items-center gap-2">
          <span className="text-sm" style={{ color: TOKENS.textDim }}>
            Loading embedded fonts…
          </span>
          <span className="text-xs" style={{ color: TOKENS.textFaint }}>
            Registering font bytes from the package before first render
          </span>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3">
        <button
          onClick={() => fileInputRef.current?.click()}
          className="px-8 py-4 rounded-md text-sm font-medium transition-colors"
          style={{
            border: `1px solid ${dragOver ? TOKENS.accent : TOKENS.hairline}`,
            background: dragOver ? "rgba(232,163,61,0.08)" : TOKENS.panel,
            color: TOKENS.text,
          }}
        >
          Play ADVX File
        </button>

        <button
          onClick={onLoadSample}
          className="text-xs"
          style={{ color: TOKENS.textFaint, textDecoration: "underline" }}
        >
          or load the bundled sample ad
        </button>
        </div>
      )}

      {parseErrors && (
        <div
          className="absolute top-1/2 mt-24 flex flex-col gap-1.5 px-4 py-3 rounded-md max-w-md"
          style={{ background: TOKENS.panel, border: `1px solid #6B3A2E` }}
        >
          <div className="flex items-center gap-2 text-xs font-medium" style={{ color: "#E88B6B" }}>
            <AlertTriangle size={13} />
            Couldn't load this file
          </div>
          {parseErrors.map((err, i) => (
            <div key={i} className="text-xs" style={{ color: TOKENS.textDim, fontFamily: "IBM Plex Mono, monospace" }}>
              {err}
            </div>
          ))}
        </div>
      )}

      <div
        className="absolute bottom-6 left-6 text-xs"
        style={{ color: TOKENS.textFaint }}
      >
        Drop an .advx file here, or click above
      </div>
    </div>
  );
}

function Canvas({
  videoRef,
  baseLayer,
  onLoadedMetadata,
  onEnded,
  durationWarning,
  activeElements,
  playhead,
  selectedId,
  setSelectedId,
  editingId,
  onEdit,
}) {
  return (
    <div
      className="flex-1 relative overflow-hidden flex items-center justify-center"
      style={{ background: TOKENS.canvas }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setSelectedId(null); // tap empty canvas = deselect
      }}
    >
      {/* Real base layer: a <video> element is the master clock. The
          runtime never seeks by writing to a "playhead" independently —
          it seeks the video, and reads currentTime back via rAF. */}
      <video
        ref={videoRef}
        src={baseLayer?.src}
        muted
        playsInline
        onLoadedMetadata={onLoadedMetadata}
        onEnded={onEnded}
        className="absolute inset-0 w-full h-full object-cover"
      />

      {durationWarning && (
        <div
          className="absolute top-3 left-3 flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded"
          style={{ background: TOKENS.panel, border: "1px solid #6B3A2E", color: "#E88B6B" }}
        >
          <AlertTriangle size={12} />
          {durationWarning}
        </div>
      )}

      {activeElements.map((el) => {
        const isSelected = selectedId === el.id || editingId === el.id;
        const anim = computeVisualStyle(el, playhead, isSelected); // full visibility forced while selected/editing
        return (
          <div
            key={el.id}
            className="absolute cursor-pointer"
            style={{
              left: `${el.position.xPct}%`,
              top: `${el.position.yPct}%`,
              transform: "translate(-50%, -50%)",
            }}
            tabIndex={0}
            role="button"
            aria-label={`Edit text element: ${el.content}`}
            onMouseEnter={() => setSelectedId(el.id)}
            onMouseLeave={() => setSelectedId((cur) => (cur === el.id ? null : cur))}
            onFocus={() => setSelectedId(el.id)}
            onBlur={() => setSelectedId((cur) => (cur === el.id ? null : cur))}
            onClick={(e) => {
              e.stopPropagation(); // tap selects — doesn't fall through to canvas deselect
              setSelectedId(el.id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onEdit(el.id);
              } else if (e.key === "Escape") {
                e.currentTarget.blur();
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              onEdit(el.id);
            }}
          >
            <span
              style={{
                fontFamily: el.style.fontFamily,
                fontSize: el.style.fontSize,
                color: el.style.color,
                outline: isSelected ? `1px dashed ${TOKENS.accent}` : "none",
                outlineOffset: 6,
                padding: "2px 4px",
                whiteSpace: "nowrap",
                opacity: anim.opacity,
                transform: anim.transform,
                filter: anim.filter,
                transformOrigin: "center",
                display: "inline-block",
              }}
            >
              {el.content}
            </span>

            {isSelected && (
              <div
                className="absolute -top-7 left-1/2 flex items-center gap-2"
                style={{ transform: "translateX(-50%)" }}
              >
                <span
                  className="text-xs px-2 py-0.5 rounded"
                  style={{
                    fontFamily: "IBM Plex Mono, monospace",
                    background: TOKENS.panelRaised,
                    color: TOKENS.textFaint,
                    border: `1px solid ${TOKENS.hairline}`,
                  }}
                >
                  {el.id}
                </span>
                <button
                  onClick={() => onEdit(el.id)}
                  className="flex items-center gap-1 text-xs px-2 py-0.5 rounded"
                  style={{
                    background: TOKENS.accent,
                    color: "#1A1300",
                    fontWeight: 500,
                  }}
                >
                  <Type size={11} />
                  Edit Text
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Timeline({ playhead, duration, elements, isPlaying, onTogglePlay, onSeek, locked, onExport }) {
  const pct = duration > 0 ? (playhead / duration) * 100 : 0;

  return (
    <div
      className="flex flex-col shrink-0 relative"
      style={{ borderTop: `1px solid ${TOKENS.hairline}`, background: TOKENS.panel }}
    >
      {locked && (
        <div
          className="absolute inset-0 z-10 flex items-center justify-center"
          style={{ background: "rgba(18,19,23,0.55)" }}
        >
          <span
            className="text-xs px-2.5 py-1 rounded"
            style={{ background: TOKENS.panelRaised, border: `1px solid ${TOKENS.hairline}`, color: TOKENS.textDim }}
          >
            Timeline locked while editing
          </span>
        </div>
      )}

      <div className={`h-14 flex items-center gap-4 px-4 ${locked ? "pointer-events-none opacity-40" : ""}`}>
        <button
          onClick={onTogglePlay}
          className="w-7 h-7 rounded-full flex items-center justify-center shrink-0"
          style={{ background: TOKENS.panelRaised, border: `1px solid ${TOKENS.hairline}` }}
        >
          {isPlaying ? <Pause size={12} /> : <Play size={12} style={{ marginLeft: 1 }} />}
        </button>

        <div
          className="flex-1 h-1 rounded-full relative cursor-pointer"
          style={{ background: TOKENS.hairline }}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = (e.clientX - rect.left) / rect.width;
            onSeek(ratio * duration);
          }}
        >
          <div
            className="h-1 rounded-full absolute left-0 top-0"
            style={{ width: `${pct}%`, background: TOKENS.accent }}
          />
          <div
            className="w-3 h-3 rounded-full absolute top-1/2 -translate-y-1/2"
            style={{ left: `calc(${pct}% - 6px)`, background: TOKENS.accent }}
          />
        </div>

        <span
          className="text-xs shrink-0"
          style={{ fontFamily: "IBM Plex Mono, monospace", color: TOKENS.textDim }}
        >
          {fmtTime(playhead)} / {fmtTime(duration)}
        </span>

        <button
          disabled={locked}
          className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded shrink-0"
          style={{ background: TOKENS.panelRaised, border: `1px solid ${TOKENS.hairline}`, color: TOKENS.text }}
          onClick={onExport}
        >
          <Download size={12} />
          Export
        </button>
      </div>

      <ElementLanes
        elements={elements}
        duration={duration}
        playhead={playhead}
        onSeek={onSeek}
        locked={locked}
      />
    </div>
  );
}

// The per-element active-range view — this is the direct visual
// counterpart to the [start, end] bars from the original spec. It reads
// straight off each element's activeRange; there's no separate timeline
// data structure to keep in sync, so this can never drift from what the
// canvas is actually gating on.
function ElementLanes({ elements, duration, playhead, onSeek, locked }) {
  if (!elements.length || duration <= 0) return null;

  return (
    <div
      className={`flex flex-col gap-1 px-4 py-2 max-h-28 overflow-y-auto ${locked ? "pointer-events-none opacity-40" : ""}`}
      style={{ borderTop: `1px solid ${TOKENS.hairline}` }}
    >
      {elements.map((el) => {
        const [start, end] = el.activeRange;
        const left = (start / duration) * 100;
        const width = ((end - start) / duration) * 100;
        const isActive = playhead >= start && playhead < end;
        return (
          <div key={el.id} className="flex items-center gap-2">
            <span
              className="text-xs shrink-0 truncate"
              style={{
                width: 96,
                fontFamily: "IBM Plex Mono, monospace",
                color: isActive ? TOKENS.text : TOKENS.textFaint,
              }}
              title={el.content}
            >
              {el.content}
            </span>
            <div
              className="flex-1 h-3 rounded-sm relative cursor-pointer"
              style={{ background: TOKENS.canvas }}
              onClick={() => onSeek(start)}
              title={`${fmtTime(start)} \u2192 ${fmtTime(end)}`}
            >
              <div
                className="absolute top-0 h-3 rounded-sm"
                style={{
                  left: `${left}%`,
                  width: `${width}%`,
                  background: isActive ? TOKENS.accent : TOKENS.accentDim,
                  opacity: isActive ? 1 : 0.5,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function EditPanel({ draft, setDraft, onDone, onDiscard }) {
  const setStyle = (patch) => setDraft((d) => ({ ...d, style: { ...d.style, ...patch } }));
  const props = draft.schema?.properties || {};
  const errors = validateDraft(draft);
  const hasErrors = Object.keys(errors).length > 0;

  return (
    <div
      className="w-80 shrink-0 flex flex-col"
      style={{ borderLeft: `1px solid ${TOKENS.hairline}`, background: TOKENS.panel }}
    >
      <div
        className="flex items-center justify-between px-4 h-10 shrink-0"
        style={{ borderBottom: `1px solid ${TOKENS.hairline}` }}
      >
        <span
          className="text-xs tracking-wide"
          style={{ fontFamily: "Space Grotesk, sans-serif", color: TOKENS.textDim }}
        >
          EDIT PANEL
        </span>
        <button onClick={onDiscard} style={{ color: TOKENS.textFaint }}>
          <X size={14} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-5">
        {props.fontFamily && (
          <Field label="Font style" error={errors.fontFamily}>
            <select
              value={draft.style.fontFamily}
              onChange={(e) => setStyle({ fontFamily: e.target.value })}
              className="w-full text-sm rounded px-2 py-1.5"
              style={{ background: TOKENS.panelRaised, border: `1px solid ${errors.fontFamily ? "#8A4A3A" : TOKENS.hairline}`, color: TOKENS.text }}
            >
              {props.fontFamily.options.map((f) => (
                <option key={f} value={f}>
                  {FONT_DISPLAY_NAMES[f] || f}
                </option>
              ))}
            </select>
          </Field>
        )}

        {props.fontSize && (
          <Field label={`Font size — ${draft.style.fontSize}px`} error={errors.fontSize}>
            <input
              type="range"
              min={props.fontSize.min}
              max={props.fontSize.max}
              value={draft.style.fontSize}
              onChange={(e) => setStyle({ fontSize: Number(e.target.value) })}
              className="w-full"
              style={{ accentColor: TOKENS.accent }}
            />
          </Field>
        )}

        {props.color && (
          <Field label="Font colour" error={errors.color}>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={draft.style.color}
                onChange={(e) => setStyle({ color: e.target.value })}
                className="w-8 h-8 rounded cursor-pointer"
                style={{ border: `1px solid ${TOKENS.hairline}`, background: "none", padding: 0 }}
              />
              <span
                className="text-xs"
                style={{ fontFamily: "IBM Plex Mono, monospace", color: TOKENS.textDim }}
              >
                {draft.style.color.toUpperCase()}
              </span>
            </div>
          </Field>
        )}

        {props.content && (
          <Field
            label="Text content"
            error={errors.content}
            hint={props.content.maxLength ? `${draft.content.length}/${props.content.maxLength}` : null}
          >
            <input
              type="text"
              value={draft.content}
              maxLength={props.content.maxLength}
              onChange={(e) => setDraft((d) => ({ ...d, content: e.target.value }))}
              className="w-full text-sm rounded px-2 py-1.5"
              style={{ background: TOKENS.panelRaised, border: `1px solid ${errors.content ? "#8A4A3A" : TOKENS.hairline}`, color: TOKENS.text }}
            />
          </Field>
        )}

        {props.animation && (
          <Field label="Animation preset" error={errors.animation}>
            <div className="flex gap-2">
              {props.animation.options.map((p) => {
                const active = draft.animation === p;
                return (
                  <button
                    key={p}
                    onClick={() => setDraft((d) => ({ ...d, animation: p }))}
                    className="flex-1 text-xs py-1.5 rounded"
                    style={{
                      background: active ? TOKENS.accent : TOKENS.panelRaised,
                      color: active ? "#1A1300" : TOKENS.text,
                      border: `1px solid ${active ? TOKENS.accent : TOKENS.hairline}`,
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    {p}
                  </button>
                );
              })}
            </div>
          </Field>
        )}

        <div
          className="text-xs px-3 py-2 rounded"
          style={{ fontFamily: "IBM Plex Mono, monospace", color: TOKENS.textFaint, background: TOKENS.canvas }}
        >
          {draft.id}
        </div>
      </div>

      <div className="p-4 shrink-0 flex flex-col gap-2" style={{ borderTop: `1px solid ${TOKENS.hairline}` }}>
        {hasErrors && (
          <span className="text-xs" style={{ color: "#E88B6B" }}>
            Fix highlighted fields before committing.
          </span>
        )}
        <button
          onClick={onDone}
          disabled={hasErrors}
          className="w-full py-2 rounded text-sm font-medium"
          style={{
            background: hasErrors ? TOKENS.panelRaised : TOKENS.accent,
            color: hasErrors ? TOKENS.textFaint : "#1A1300",
            cursor: hasErrors ? "not-allowed" : "pointer",
          }}
        >
          Done
        </button>
      </div>
    </div>
  );
}

function Field({ label, children, error, hint }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs" style={{ color: TOKENS.textDim }}>
          {label}
        </span>
        {hint && (
          <span className="text-xs" style={{ fontFamily: "IBM Plex Mono, monospace", color: TOKENS.textFaint }}>
            {hint}
          </span>
        )}
      </div>
      {children}
      {error && (
        <span className="text-xs" style={{ color: "#E88B6B" }}>
          {error}
        </span>
      )}
    </div>
  );
}
