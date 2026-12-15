import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";

// Compare the entire restored installation with a digest outside the cache.
// Never load code from node_modules while inspecting it.
export function treeDigest(root) {
  const hash = createHash("sha256");
  function visit(name) {
    const file = join(root, name);
    const stat = lstatSync(file);
    const record = (...fields) => hash.update(JSON.stringify([name, ...fields]) + "\n");
    if (stat.isDirectory()) {
      record("directory");
      for (const child of readdirSync(file).sort()) visit(join(name, child));
    } else if (stat.isSymbolicLink()) {
      record("link", readlinkSync(file));
    } else if (stat.isFile()) {
      record("file", Boolean(stat.mode & 0o111), createHash("sha256").update(readFileSync(file)).digest("hex"));
    } else {
      throw new Error("Unexpected entry in the CLI installation");
    }
  }
  visit("");
  return hash.digest("hex");
}

if (import.meta.main) console.log(treeDigest(process.argv[2]));
