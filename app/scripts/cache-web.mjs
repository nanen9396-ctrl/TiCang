import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";

// Version the complete app shell together with its same-origin OCR resources.
const root = "dist/client/";
const files = readdirSync(root, { recursive: true })
  .filter(file => statSync(root + file).isFile() && !["offline.js", "offline-info.json"].includes(file)).sort();
const info = "offline-info.json";
writeFileSync(root + info, JSON.stringify({
  bytes: files.reduce((sum, file) => sum + statSync(root + file).size, 0),
  ocrBytes: files.filter(file => file.replaceAll("\\", "/").startsWith("ocr/"))
    .reduce((sum, file) => sum + statSync(root + file).size, 0),
  files: files.length,
}));
files.push(info);
const hash = createHash("sha256");
for (const file of files) hash.update(file).update(readFileSync(root + file));
// Workers Static Assets redirects /index.html to /. Cache the canonical
// navigation response directly so Chromium accepts it on offline reload.
const urls = files.map(file => file === "index.html" ? "/" : "/" + file.replaceAll("\\", "/"));
const worker = readFileSync("scripts/offline.js", "utf8");
writeFileSync(root + "offline.js", `const version = "ticang-${hash.update(worker).digest("hex")}";
const resources = ${JSON.stringify(urls)};
${worker}`);
