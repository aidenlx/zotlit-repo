import { readFileSync, writeFileSync } from "node:fs";

export function damageFile(path: string, from = 0, to?: number): void {
  const bytes = readFileSync(path);
  bytes.fill(0xab, from, to);
  writeFileSync(path, bytes);
}
