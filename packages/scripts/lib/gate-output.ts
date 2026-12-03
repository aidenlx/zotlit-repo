import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface GateOutput {
  readonly path: string;
}

export function teeGateOutput(path: string): GateOutput {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (
      chunk: string | Uint8Array,
      ...rest: unknown[]
    ) => boolean;
    stream.write = (chunk: string | Uint8Array, ...rest: unknown[]) => {
      const text =
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
      appendFileSync(path, text);
      return write(chunk, ...rest);
    };
  }
  return { path };
}
