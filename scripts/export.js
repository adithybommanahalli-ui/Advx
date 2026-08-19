// ---------------------------------------------------------------------------
// ADVX EXPORT PIPELINE — zip container + embedded fonts + real blur.
//
// Reuses parser.js for loading/validation (same guarantee as always: a
// composition that fails validation is refused, never partially exported).
// Two things that were placeholders before are now real:
//
//   1. FONTS ARE EXTRACTED FROM THE PACKAGE, NOT THE SYSTEM. fontfile= for
//      each drawtext filter points at a temp file written from the zip's
//      own font bytes. If the package embeds it, export renders with it —
//      full stop, no dependency on what happens to be installed here.
//
//   2. BLUR IS A REAL FFMPEG FILTER GRAPH, NOT A FADE SUBSTITUTE. Each Blur
//      element gets its own transparent text layer (color source -> yuva420p
//      -> drawtext -> gblur -> fade in/out) composited onto the running
//      frame via `overlay`. One real limitation, stated plainly: ffmpeg's
//      gblur has no per-frame sigma expression, so the blur radius is a
//      step function (on during the transition window, off once fully
//      shown/hidden) rather than a continuous ramp. Alpha still ramps
//      smoothly via the native `fade` filter, so the overall effect reads
//      as blur-in/blur-out even though the blur amount itself steps.
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");
const { parseADVX } = require("../src/parser");

const ANIM_DURATION = 0.4; // must match advx-player.jsx

function hexToFFColor(hex) {
  return "0x" + hex.replace("#", "");
}

function escapeDrawtext(str) {
  return str.replace(/\\/g, "\\\\\\\\").replace(/:/g, "\\:").replace(/'/g, "\u2019");
}

function buildAlphaExpr(start, end, windowSec) {
  return (
    `if(lt(t-${start},${windowSec}),(t-${start})/${windowSec},` +
    `if(lt(${end}-t,${windowSec}),(${end}-t)/${windowSec},1))`
  );
}

function getVideoDimensions(videoPath) {
  const out = execFileSync("ffprobe", [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height",
    "-of", "csv=s=x:p=0",
    videoPath,
  ]).toString().trim();
  const [w, h] = out.split("x").map(Number);
  return { width: w, height: h };
}

function buildFilterGraph(elements, fontPaths, duration, W, H) {
  const sorted = [...elements].sort((a, b) => a.zOrder - b.zOrder);
  let mainLabel = "[0:v]";
  const lines = [];

  sorted.forEach((el, i) => {
    const [start, end] = el.activeRange;
    const windowSec = Math.min(ANIM_DURATION, (end - start) / 2);
    const alphaExpr = buildAlphaExpr(start, end, windowSec);
    const fontfile = fontPaths[el.style.fontFamily];
    if (!fontfile) throw new Error(`No embedded font found for family "${el.style.fontFamily}" (element "${el.id}").`);
    const color = hexToFFColor(el.style.color);
    const text = escapeDrawtext(el.content);
    const baseSize = el.style.fontSize;
    const x = `(w*${el.position.xPct}/100)-(text_w/2)`;
    const y = `(h*${el.position.yPct}/100)-(text_h/2)`;

    if (el.animation === "Fade" || el.animation === "Zoom") {
      const fontsizeExpr = el.animation === "Zoom" ? `${baseSize}*(0.6+0.4*(${alphaExpr}))` : `${baseSize}`;
      const outLabel = `[v${i}]`;
      lines.push(
        `${mainLabel}drawtext=fontfile=${fontfile}:text='${text}':fontsize='${fontsizeExpr}':` +
        `fontcolor=${color}:alpha='${alphaExpr}':x=${x}:y=${y}:` +
        `enable='between(t,${start},${end})'${outLabel}`
      );
      mainLabel = outLabel;
      return;
    }

    // Blur: real per-element sub-layer, composited via overlay.
    const bg = `[bg${i}]`, bgfmt = `[bgfmt${i}]`, bgtxt = `[bgtxt${i}]`, bgblur = `[bgblur${i}]`, bgfade = `[bgfade${i}]`;
    const outLabel = `[v${i}]`;

    lines.push(`color=c=black@0.0:s=${W}x${H}:d=${duration}${bg}`);
    lines.push(`${bg}format=yuva420p${bgfmt}`);
    lines.push(
      `${bgfmt}drawtext=fontfile=${fontfile}:text='${text}':fontsize=${baseSize}:` +
      `fontcolor=${color}:x=${x}:y=${y}:enable='between(t,${start},${end})'${bgtxt}`
    );
    // Blur only during the enter/exit windows — steps on/off rather than
    // ramping continuously (see header note); alpha (below) ramps smoothly.
    lines.push(
      `${bgtxt}gblur=sigma=6:enable='between(t,${start},${start + windowSec})+between(t,${end - windowSec},${end})'${bgblur}`
    );
    lines.push(
      `${bgblur}fade=t=in:st=${start}:d=${windowSec}:alpha=1,fade=t=out:st=${end - windowSec}:d=${windowSec}:alpha=1${bgfade}`
    );
    lines.push(`${mainLabel}${bgfade}overlay=0:0:enable='between(t,${start},${end})'${outLabel}`);
    mainLabel = outLabel;
  });

  return { graph: lines.join(";\n"), outputLabel: mainLabel };
}

function exportADVX(zipBuffer, outPath) {
  const result = parseADVX(zipBuffer);
  if (!result.ok) {
    throw new Error("Refusing to export — invalid composition:\n" + result.errors.join("\n"));
  }
  if (!result.videoBytes) {
    throw new Error("No video asset found in the package.");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "advx-export-"));
  const videoPath = path.join(tmpDir, "base.mp4");
  fs.writeFileSync(videoPath, result.videoBytes);

  const fontPaths = {};
  for (const [key, bytes] of Object.entries(result.fontBytes)) {
    const p = path.join(tmpDir, `${key}.ttf`);
    fs.writeFileSync(p, bytes);
    fontPaths[key] = p;
  }

  const { width, height } = getVideoDimensions(videoPath);
  const { graph, outputLabel } = buildFilterGraph(result.elements, fontPaths, result.duration, width, height);

  const args = [
    "-y",
    "-i", videoPath,
    "-filter_complex", graph,
    "-map", outputLabel,
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "23",
    "-pix_fmt", "yuv420p",
    "-t", String(result.duration),
    outPath,
  ];

  try {
    execFileSync("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    console.error("ffmpeg stderr:\n", e.stderr?.toString());
    throw e;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {};
}

module.exports = { exportADVX };

if (require.main === module) {
  const inPath = process.argv[2];
  const outPath = process.argv[3];
  if (!inPath || !outPath) {
    console.error("Usage: node scripts/export.js <input.advx> <output.mp4>");
    process.exit(1);
  }
  const zipBuffer = fs.readFileSync(inPath);
  exportADVX(zipBuffer, outPath);
  console.log(`Exported -> ${outPath}`);
}
