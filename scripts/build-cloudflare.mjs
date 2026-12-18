import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const output = join(root, "dist");
const publicPaths = [
  "assets",
  "data",
  "src",
  "echipa",
  "rapoarte-z",
  "reparatii",
  "salariu",
  "servicii",
  "taxe",
  "vanzari"
];
const rootFiles = ["index.html", "manifest.webmanifest", "sw.js", "offline.html"];

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

for (const relativePath of [...publicPaths, ...rootFiles]) {
  const source = join(root, relativePath);
  if (!existsSync(source)) {
    throw new Error(`Required public path is missing: ${relativePath}`);
  }
  cpSync(source, join(output, relativePath), { recursive: true });
}

console.log(`Cloudflare output prepared: ${output}`);
