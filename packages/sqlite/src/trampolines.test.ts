import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { collectTrampolines } from "./collect-trampolines.ts";
import { MissingTrampolineError } from "./errors.ts";
import { trampolinesFrom } from "./wasm-callbacks.ts";
import { loadSqliteWasm } from "./wasm.ts";

const require = createRequire(import.meta.url);
const wasm = readFileSync(
  require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
);
const directory = new URL("trampolines/", import.meta.url);

describe("the trampoline modules", () => {
  it("are the files that the collect script makes", async () => {
    const collected = await collectTrampolines(wasm);
    const committed = new Map(
      readdirSync(directory).map((name) => {
        const bytes = readFileSync(new URL(name, directory));
        return [
          name,
          name.endsWith(".ts") ? bytes.toString("utf8") : new Uint8Array(bytes),
        ];
      }),
    );
    expect(committed).toEqual(collected);
  });

  it("fail a load on a callback signature that has no module, with the signature and the collect command", async () => {
    const failure = await loadSqliteWasm({
      wasm,
      storage: "memory",
      trampolines: trampolinesFrom(new Map()),
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(MissingTrampolineError);
    expect(failure).toMatchObject({ signature: "i(ippp)" });
    expect((failure as Error).message).toContain("collect:trampolines");
    expect("WhWasmUtilInstaller" in globalThis).toBe(false);
  });
});
