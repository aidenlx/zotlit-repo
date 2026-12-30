// Runs the official pandoc-3.15.wasm of the jgm/pandoc release. `convert(options, stdin, files)` is synchronous after `openPandoc()`.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import { load } from "./load.mjs";
const { pandocRelease } = await import(
  load.resolve("@zotlit/pandoc-pack/pandoc-release.ts")
);
const { ConsoleStdout, File, OpenFile, PreopenDirectory, WASI } = createRequire(
  load.resolve("@zotlit/pandoc-pack/package.json"),
)("@bjorn3/browser_wasi_shim");
const WASM = join(await pandocRelease(), "pandoc.wasm");
const RTS = ["pandoc.wasm", "+RTS", "-H64m", "-RTS"];
const enc = new TextEncoder(),
  dec = new TextDecoder();
let compiled;

export async function openPandoc(module) {
  compiled ??= module ?? (await WebAssembly.compile(await readFile(WASM)));
  const fs = new Map();
  const line = () => {};
  const wasi = new WASI(
    RTS,
    [],
    [
      new OpenFile(new File(new Uint8Array(), { readonly: true })),
      ConsoleStdout.lineBuffered(line),
      ConsoleStdout.lineBuffered(line),
      new PreopenDirectory("/", fs),
    ],
    { debug: false },
  );
  const { exports: x } = await WebAssembly.instantiate(compiled, {
    wasi_snapshot_preview1: wasi.wasiImport,
  });
  wasi.initialize({ exports: x });
  x.__wasm_call_ctors();
  const put = (b) => {
    const p = x.malloc(b.length + 1);
    const m = new Uint8Array(x.memory.buffer);
    m.set(b, p);
    m[p + b.length] = 0;
    return p;
  };
  const args = RTS.map((a) => put(enc.encode(a)));
  const argv = x.malloc(4 * (RTS.length + 1)),
    argc = x.malloc(4),
    argvp = x.malloc(4);
  const v = new DataView(x.memory.buffer);
  args.forEach((p, i) => v.setUint32(argv + 4 * i, p, true));
  v.setUint32(argv + 4 * RTS.length, 0, true);
  v.setUint32(argc, RTS.length, true);
  v.setUint32(argvp, argv, true);
  x.hs_init_with_rtsopts(argc, argvp);
  return function convert(options, stdin, files = {}) {
    const o = enc.encode(JSON.stringify(options)),
      p = put(o);
    fs.clear();
    const out = new File(new Uint8Array()),
      err = new File(new Uint8Array());
    fs.set("stdin", new File(enc.encode(stdin), { readonly: true }));
    fs.set("stdout", out);
    fs.set("stderr", err);
    fs.set("warnings", new File(new Uint8Array()));
    for (const [name, data] of Object.entries(files))
      fs.set(name, new File(enc.encode(data), { readonly: true }));
    x.convert(p, o.length);
    x.free?.(p);
    const stderr = dec.decode(err.data);
    return {
      stdout: dec.decode(out.data),
      stderr,
      bytes: x.memory.buffer.byteLength,
    };
  };
}
