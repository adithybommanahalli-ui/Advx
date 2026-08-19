const { writeZip, readZip } = require("../src/zip");
const os = require("os");
const fs = require("fs");
const path = require("path");

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`  ok - ${name}`); }
  else { fail++; console.log(`  FAIL - ${name}`); }
}

const entries = [
  { name: "scene.json", data: Buffer.from(JSON.stringify({ hello: "world" })) },
  { name: "assets/video.mp4", data: Buffer.from([0, 1, 2, 3, 255, 254, 253, 10, 20, 30]) },
  { name: "fonts/sans.ttf", data: Buffer.alloc(5000, 7) }, // simulate a real-size binary blob
];

const zipBuf = writeZip(entries);
console.log("zip size:", zipBuf.length, "bytes");

const extracted = readZip(zipBuf);

check("all 3 entries present", Object.keys(extracted).length === 3);
check("scene.json round-trips as JSON", JSON.parse(extracted["scene.json"].toString("utf8")).hello === "world");
check("binary video bytes exact match", Buffer.compare(extracted["assets/video.mp4"], entries[1].data) === 0);
check("large binary font bytes exact match", Buffer.compare(extracted["fonts/sans.ttf"], entries[2].data) === 0);

// Also verify it's a real, standard zip — unzip -l should list it without complaint.
const { execFileSync } = require("child_process");
const tmpZip = path.join(os.tmpdir(), "roundtrip-test.zip");
fs.writeFileSync(tmpZip, zipBuf);
try {
  const out = execFileSync("unzip", ["-l", tmpZip]).toString();
  check("system `unzip` recognizes the file and lists all 3 entries",
    out.includes("scene.json") && out.includes("assets/video.mp4") && out.includes("fonts/sans.ttf"));
} catch (e) {
  fail++;
  console.log("  FAIL - system unzip rejected the file:", e.message);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
