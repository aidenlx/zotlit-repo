import { fillMissing } from "@zotlit/plugin-kernel/worker/fills.ts";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";

import type { PassJob } from "./pass.ts";

interface PassScope {
  importScripts(...urls: string[]): void;
  postMessage(message: unknown): void;
  addEventListener(
    type: "message",
    listener: (event: { data: PassJob }) => void,
  ): void;
  readonly zotlitFloorPiece: string;
}

const isPassScope = (value: object): value is PassScope =>
  "importScripts" in value &&
  typeof value.importScripts === "function" &&
  "postMessage" in value &&
  typeof value.postMessage === "function" &&
  "addEventListener" in value &&
  typeof value.addEventListener === "function";

if (!isPassScope(self)) throw new Error("Not a worker scope");
const scope = self;

let memory: WebAssembly.Memory | undefined;
let engine: Record<string, (...args: number[]) => number> | undefined;
const instantiate = WebAssembly.instantiate.bind(WebAssembly);
WebAssembly.instantiate = (async (
  source: BufferSource,
  imports?: WebAssembly.Imports,
) => {
  memory = (imports?.env?.memory as WebAssembly.Memory | undefined) ?? memory;
  const made = await instantiate(source, imports);
  engine = made.instance.exports as never;
  return made;
}) as typeof WebAssembly.instantiate;

const heapPeakMiB = () => {
  if (!engine || !memory) return 0;
  const pointer = engine.sqlite3_malloc!(8);
  engine.sqlite3_status!(0, pointer, pointer + 4, 1);
  const highwater = new Int32Array(memory.buffer, pointer, 2)[1]!;
  engine.sqlite3_free!(pointer);
  return Math.round((highwater / 1048576) * 100) / 100;
};

const wasmMiB = () =>
  Math.round(((memory?.buffer.byteLength ?? 0) / 1048576) * 10) / 10;

scope.addEventListener("message", ({ data }) => {
  void fillMissing(self, ZOTLIT_FLOOR, {
    floor: () => scope.importScripts(scope.zotlitFloorPiece),
  })
    .then(() => import("./pass.ts"))
    .then(({ runPass }) => runPass(data, { wasmMiB, heapPeakMiB }))
    .then(
      (result) => scope.postMessage({ result }),
      (error: unknown) =>
        scope.postMessage({
          error:
            error instanceof Error
              ? `${error.name}: ${error.message}\n${error.stack ?? ""}`
              : String(error),
        }),
    );
});
