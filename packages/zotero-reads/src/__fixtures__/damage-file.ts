import { readFileSync, writeFileSync } from "node:fs";

export function damageFile(path: string, from = 0): void {
  const bytes = readFileSync(path);
  bytes.fill(0xab, from);
  writeFileSync(path, bytes);
}
