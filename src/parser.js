// ---------------------------------------------------------------------------
// ADVX PARSER — Phase 2/3 + zip packaging + font-embedding validation.
//
// Accepts either:
//   - a real .advx zip (STORE-only, see zip.js) — the real container format
//   - a plain {scene, editable, values} JS object — kept for backward
//     compatibility with earlier tests / tooling that builds one in memory
//
// New validation in this pass: every fontFamily an element's editable
// schema can select must resolve to a key in scene.fonts. This is the
// concrete enforcement of "editable nodes need full embedded fonts" —
// a composition that references a font it didn't embed is now a load
// error, not a runtime surprise when someone types unsupported glyphs.
// ---------------------------------------------------------------------------

const { readZip } = require("./zip");

function isZipBuffer(buf) {
  return buf && buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b; // "PK"
}

// Normalizes either input shape into { scene, editable, values, fontBytes }
// fontBytes: { [fontKey]: Buffer } — only populated for zip containers.
function loadContainer(input) {
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    if (!isZipBuffer(input)) {
      throw new Error("Input is binary but not a recognizable ZIP file (missing PK signature).");
    }
    const files = readZip(input);
    const need = ["scene.json", "editable.json", "values.json"];
    for (const n of need) {
      if (!files[n]) throw new Error(`ZIP is missing required entry "${n}".`);
    }
    const scene = JSON.parse(files["scene.json"].toString("utf8"));
    const editable = JSON.parse(files["editable.json"].toString("utf8"));
    const values = JSON.parse(files["values.json"].toString("utf8"));

    const fontBytes = {};
    if (scene.fonts) {
      for (const [key, filePath] of Object.entries(scene.fonts)) {
        if (files[filePath]) fontBytes[key] = files[filePath];
      }
    }

    let videoBytes = null;
    if (scene.baseLayer && files[scene.baseLayer.src]) {
      videoBytes = files[scene.baseLayer.src];
    }

    return { scene, editable, values, fontBytes, videoBytes, isZip: true };
  }

  // Plain object container (legacy / test path)
  return { scene: input.scene, editable: input.editable, values: input.values, fontBytes: {}, videoBytes: null, isZip: false };
}

function parseADVX(input) {
  const errors = [];
  let scene, editable, values, fontBytes, videoBytes, isZip;

  try {
    ({ scene, editable, values, fontBytes, videoBytes, isZip } = loadContainer(input));
  } catch (e) {
    return { ok: false, errors: [e.message] };
  }

  if (!scene) errors.push("Missing scene.json section.");
  if (!editable) errors.push("Missing editable.json section.");
  if (!values) errors.push("Missing values.json section.");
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
      errors.push(`Element missing a valid string id: ${JSON.stringify(el)}`);
      continue;
    }
    if (seen.has(el.id)) {
      errors.push(`Duplicate element id in scene.elements: "${el.id}"`);
      continue;
    }
    seen.add(el.id);
    sceneIds.add(el.id);

    if (!Array.isArray(el.activeRange) || el.activeRange.length !== 2) {
      errors.push(`Element "${el.id}" has an invalid activeRange.`);
      continue;
    }
    const [start, end] = el.activeRange;
    if (typeof start !== "number" || typeof end !== "number" || start >= end) {
      errors.push(`Element "${el.id}" activeRange must satisfy start < end.`);
    }
    if (start < 0 || end > scene.duration) {
      errors.push(`Element "${el.id}" activeRange [${start}, ${end}] falls outside composition duration (${scene.duration}s).`);
    }
    if (!el.position || typeof el.position.xPct !== "number" || typeof el.position.yPct !== "number") {
      errors.push(`Element "${el.id}" is missing a valid position.`);
    }
  }

  const editableIds = new Set(Object.keys(editable));
  const valueIds = new Set(Object.keys(values));

  for (const id of sceneIds) {
    if (!editableIds.has(id)) errors.push(`Element "${id}" has no entry in editable.json.`);
    if (!valueIds.has(id)) errors.push(`Element "${id}" has no entry in values.json.`);
  }
  for (const id of editableIds) {
    if (!sceneIds.has(id)) errors.push(`editable.json has orphaned entry "${id}" with no matching scene element.`);
  }
  for (const id of valueIds) {
    if (!sceneIds.has(id)) errors.push(`values.json has orphaned entry "${id}" with no matching scene element.`);
  }

  // Font-embedding integrity: every fontFamily option any element's schema
  // offers, and every fontFamily any element's values actually set, must
  // resolve to a key declared in scene.fonts. A composition that can select
  // or does use an unembedded font is refused, not loaded with a silent
  // fallback.
  if (scene.fonts) {
    const declaredFonts = new Set(Object.keys(scene.fonts));
    for (const id of sceneIds) {
      const fontProp = editable[id]?.properties?.fontFamily;
      if (fontProp?.type === "enum") {
        for (const opt of fontProp.options) {
          if (!declaredFonts.has(opt)) {
            errors.push(`Element "${id}" editable.json offers fontFamily option "${opt}" but scene.fonts does not declare it.`);
          }
        }
      }
      const usedFont = values[id]?.fontFamily;
      if (usedFont && !declaredFonts.has(usedFont)) {
        errors.push(`Element "${id}" values.json uses fontFamily "${usedFont}" which is not embedded in scene.fonts.`);
      }
    }
  }

  if (errors.length) return { ok: false, errors };

  const elements = scene.elements.map((el) => {
    const v = values[el.id];
    const schema = editable[el.id];
    return {
      id: el.id,
      type: el.type,
      activeRange: el.activeRange,
      position: el.position,
      zOrder: el.zOrder ?? 0,
      content: v.content,
      style: { fontFamily: v.fontFamily, fontSize: v.fontSize, color: v.color },
      animation: v.animation,
      schema,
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

module.exports = { parseADVX };
