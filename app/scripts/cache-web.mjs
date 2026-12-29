import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";

// Version the complete app shell together with its same-origin OCR resources.
const root = "dist/client/";
const files = readdirSync(root, { recursive: true })
  .filter(file => statSync(root + file).isFile() && file !== "offline.js").sort();
const hash = createHash("sha256");
for (const file of files) hash.update(file).update(readFileSync(root + file));
const urls = files.map(file => "/" + file.replaceAll("\\", "/"));
const worker = readFileSync("scripts/offline.js", "utf8");
writeFileSync(root + "offline.js", `const version = "ticang-${hash.update(worker).digest("hex")}";
const resources = ${JSON.stringify(urls)};
${worker}`);
