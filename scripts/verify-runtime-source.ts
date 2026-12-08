import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const directory = new URL("../vendor/prime-agent-runtime/", import.meta.url);
const manifest: Record<string, string> = JSON.parse(readFileSync(new URL("UPSTREAM-SHA256.json", directory), "utf8"));
for (const [file, expected] of Object.entries(manifest)) {
  const actual = createHash("sha256").update(readFileSync(new URL(file, directory))).digest("hex");
  assert.equal(actual, expected, `Source upstream modifiée : ${file}`);
}
console.log(`${Object.keys(manifest).length} fichiers upstream identiques au manifeste SHA-256.`);
