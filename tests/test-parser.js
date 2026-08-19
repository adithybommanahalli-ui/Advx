const { parseADVX } = require("../src/parser");
const sample = require("./fixtures/sample-ad.advx.json");

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) {
    pass++;
    console.log(`  ok  - ${name}`);
  } else {
    fail++;
    console.log(`  FAIL - ${name}`);
  }
}

console.log("1) Happy path — valid sample file");
{
  const result = parseADVX(sample);
  check("parses successfully", result.ok === true);
  check("duration is 15", result.duration === 15);
  check("all three elements present", result.elements?.length === 3);
  const rupee = result.elements.find((e) => e.id === "text_4f2a");
  check("text_4f2a content merged from values.json", rupee.content === "₹500");
  check("text_4f2a schema attached from editable.json", !!rupee.schema);
}

console.log("\n2) Missing values.json entry for a scene element");
{
  const broken = clone(sample);
  delete broken.values.text_9c31;
  const result = parseADVX(broken);
  check("parse fails", result.ok === false);
  check("error names the missing element", result.errors.some((e) => e.includes("text_9c31") && e.includes("values.json")));
}

console.log("\n3) Orphaned values.json entry (id not in scene) — must not silently attach to wrong element");
{
  const broken = clone(sample);
  broken.values.text_ghost = { content: "should never render", fontFamily: "sans", fontSize: 10, color: "#fff", animation: "Fade" };
  const result = parseADVX(broken);
  check("parse fails rather than ignoring the orphan", result.ok === false);
  check("error identifies the orphan", result.errors.some((e) => e.includes("text_ghost")));
}

console.log("\n4) activeRange outside composition duration");
{
  const broken = clone(sample);
  broken.scene.elements[0].activeRange = [0, 999];
  const result = parseADVX(broken);
  check("parse fails", result.ok === false);
  check("error explains the range problem", result.errors.some((e) => e.includes("activeRange") && e.includes("text_4f2a")));
}

console.log("\n5) Duplicate element id in scene.elements");
{
  const broken = clone(sample);
  broken.scene.elements.push({ ...broken.scene.elements[0] });
  const result = parseADVX(broken);
  check("parse fails", result.ok === false);
  check("error flags the duplicate", result.errors.some((e) => e.includes("Duplicate")));
}

console.log("\n6) Editing one element's values must never affect another's parsed output");
{
  const modified = clone(sample);
  modified.values.text_4f2a.content = "₹499";
  const result = parseADVX(modified);
  const a = result.elements.find((e) => e.id === "text_4f2a");
  const b = result.elements.find((e) => e.id === "text_9c31");
  const c = result.elements.find((e) => e.id === "text_1e07");
  check("text_4f2a picked up the change", a.content === "₹499");
  check("text_9c31 untouched", b.content === "50% OFF");
  check("text_1e07 untouched", c.content === "Limited Time Offer");
}

console.log("7) Missing baseLayer");
{
  const broken = clone(sample);
  delete broken.scene.baseLayer;
  const result = parseADVX(broken);
  check("parse fails", result.ok === false);
  check("error names baseLayer", result.errors.some((e) => e.includes("baseLayer")));
}

console.log("\n8) Real ZIP container round-trip (sample-ad.advx, built by pack.js)");
{
  const fs = require("fs");
  const path = require("path");
  const zipBuf = fs.readFileSync(path.resolve(__dirname, "../sample-ad.advx"));
  const result = parseADVX(zipBuf);
  check("parses successfully", result.ok === true);
  if (result.ok) {
    check("duration is 15", result.duration === 15);
    check("3 elements present", result.elements.length === 3);
    check("fonts map has sans/mono/serif", ["sans", "mono", "serif"].every((k) => k in result.fonts));
    check("fontBytes actually extracted (sans > 100KB)", result.fontBytes.sans && result.fontBytes.sans.length > 100000);
    check("videoBytes extracted", result.videoBytes && result.videoBytes.length > 1000);
    const blurEl = result.elements.find((e) => e.animation === "Blur");
    check("Blur element present in sample (exercises the blur export path)", !!blurEl);
  } else {
    console.log("  ", result.errors);
  }
}

console.log("\n9) Font-embedding integrity — element uses a fontFamily not declared in scene.fonts");
{
  const broken = {
    scene: {
      duration: 10,
      baseLayer: { type: "video", src: "video.mp4" },
      fonts: { sans: "fonts/sans.ttf" },
      elements: [{ id: "text_x", type: "text", activeRange: [0, 10], position: { xPct: 50, yPct: 50 }, zOrder: 0 }],
    },
    editable: { text_x: { properties: { fontFamily: { type: "enum", options: ["sans"] } } } },
    values: { text_x: { content: "hi", fontFamily: "comic-sans-ms", fontSize: 20, color: "#FFFFFF", animation: "Fade" } },
  };
  const result = parseADVX(broken);
  check("parse fails", result.ok === false);
  check("error names the unembedded font", result.errors.some((e) => e.includes("comic-sans-ms") && e.includes("not embedded")));
}

console.log("\n10) Font-embedding integrity — editable.json OFFERS an option that isn't embedded (even if unused)");
{
  const broken = {
    scene: {
      duration: 10,
      baseLayer: { type: "video", src: "video.mp4" },
      fonts: { sans: "fonts/sans.ttf" },
      elements: [{ id: "text_x", type: "text", activeRange: [0, 10], position: { xPct: 50, yPct: 50 }, zOrder: 0 }],
    },
    editable: { text_x: { properties: { fontFamily: { type: "enum", options: ["sans", "handwriting"] } } } },
    values: { text_x: { content: "hi", fontFamily: "sans", fontSize: 20, color: "#FFFFFF", animation: "Fade" } },
  };
  const result = parseADVX(broken);
  check("parse fails", result.ok === false);
  check("error names the unembedded option", result.errors.some((e) => e.includes("handwriting") && e.includes("does not declare")));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
