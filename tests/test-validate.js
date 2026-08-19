const { validateDraft } = require("../src/validate");

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`  ok - ${name}`); }
  else { fail++; console.log(`  FAIL - ${name}`); }
}

const schema = {
  properties: {
    content: { type: "string", maxLength: 10 },
    fontFamily: { type: "enum", options: ["Inter", "Georgia"] },
    fontSize: { type: "number", min: 12, max: 96 },
    color: { type: "color" },
    animation: { type: "enum", options: ["Fade", "Blur", "Zoom"] },
  },
};

console.log("1) Valid draft");
check("no errors", Object.keys(validateDraft({
  schema, content: "short", style: { fontFamily: "Inter", fontSize: 40, color: "#FFFFFF" }, animation: "Fade",
})).length === 0);

console.log("2) content too long");
check("flags content", "content" in validateDraft({
  schema, content: "way way too long", style: { fontFamily: "Inter", fontSize: 40, color: "#FFFFFF" }, animation: "Fade",
}));

console.log("3) fontSize out of range");
check("flags fontSize", "fontSize" in validateDraft({
  schema, content: "ok", style: { fontFamily: "Inter", fontSize: 500, color: "#FFFFFF" }, animation: "Fade",
}));

console.log("4) bad hex color");
check("flags color", "color" in validateDraft({
  schema, content: "ok", style: { fontFamily: "Inter", fontSize: 40, color: "not-a-color" }, animation: "Fade",
}));

console.log("5) fontFamily not in enum");
check("flags fontFamily", "fontFamily" in validateDraft({
  schema, content: "ok", style: { fontFamily: "ComicSans", fontSize: 40, color: "#FFFFFF" }, animation: "Fade",
}));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
