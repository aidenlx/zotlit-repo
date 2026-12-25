import { loadSqliteWasm } from "@zotlit/sqlite/wasm";

import type { BenchOptions, Key } from "./bench-core.ts";
import { bench } from "./bench-core.ts";

import { wasmReplicaDriver } from "#worker/replica-driver-wasm.ts";

interface Ask extends BenchOptions {
  readonly engine: string;
  readonly library: string;
  readonly keys: readonly Key[];
  readonly prepare?: readonly string[];
  /** The switches of the prototype branch. The code of next does not read them. */
  readonly levers?: Readonly<Record<string, boolean>>;
}

let loaded:
  | {
      exports: Record<string, (...args: number[]) => number>;
      memory: WebAssembly.Memory;
    }
  | undefined;
const instantiate = WebAssembly.instantiate.bind(WebAssembly);
WebAssembly.instantiate = (async (
  source: BufferSource,
  imports?: WebAssembly.Imports,
) => {
  const made = await instantiate(source, imports);
  loaded = {
    exports: made.instance.exports as never,
    memory: imports!.env!.memory as WebAssembly.Memory,
  };
  return made;
}) as typeof WebAssembly.instantiate;

/** The peak of the memory that SQLite holds since the last call, in bytes, as the memory test reads it. */
function peak(): number {
  const { exports, memory } = loaded!;
  const pointer = exports.sqlite3_malloc!(8);
  exports.sqlite3_status!(0, pointer, pointer + 4, 1);
  const [, highwater] = new Int32Array(memory.buffer, pointer, 2);
  exports.sqlite3_free!(pointer);
  return highwater!;
}

self.onmessage = async ({ data }: MessageEvent<Ask>) => {
  try {
    Object.assign(globalThis, { __levers: data.levers });
    const wasm = new Uint8Array(await (await fetch(data.engine)).arrayBuffer());
    const file = "library.sqlite";
    using engine = await loadSqliteWasm({
      wasm,
      storage: "opfs-sahpool",
      directory: `/probe/${data.library}`,
      minimumCapacity: 12,
    });
    let imported = 0;
    if (!engine.has(file)) {
      const start = performance.now();
      const bytes = await (await fetch(`/data/${data.library}`)).arrayBuffer();
      using database = engine.open({ file });
      database.import(bytes);
      imported = performance.now() - start;
    }
    const handle = wasmReplicaDriver(engine, { tokenizerVersion: 1 }).open(
      file,
    );
    try {
      for (const text of data.prepare ?? []) handle.db.run(text);
      const rows = await bench(handle.db, data.keys, { ...data, peak });
      self.postMessage({
        result: { rows, imported, wasmBytes: loaded!.memory.buffer.byteLength },
      });
    } finally {
      handle.close();
    }
  } catch (error) {
    self.postMessage({ error: String((error as Error).stack ?? error) });
  }
};
