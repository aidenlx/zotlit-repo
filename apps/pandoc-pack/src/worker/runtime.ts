// Adapted from pandoc/pandoc-wasm `src/core.js` (pandoc-wasm 1.1.0).
// Original implementation © Tweag I/O Limited, Johannes Wilm, and pandoc-wasm contributors, MIT License.

import type { Inode } from "@bjorn3/browser_wasi_shim";
import {
  ConsoleStdout,
  File as WasiFile,
  OpenFile,
  PreopenDirectory,
  WASI,
} from "@bjorn3/browser_wasi_shim";

import { pandocHost } from "./host.ts";
import type { Conversion, ConversionResult } from "./protocol.ts";

export interface PandocRuntime {
  convert(conversion: Conversion): ConversionResult;
}

type PandocExports = {
  memory: WebAssembly.Memory;
  __wasm_call_ctors: () => void;
  malloc: (size: number) => number;
  hs_init_with_rtsopts: (argcPtr: number, argvPtr: number) => void;
  convert: (optionsPtr: number, optionsLength: number) => void;
};

const RTS_ARGS = ["pandoc.wasm", "+RTS", "-H64m", "-RTS"];

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export async function createPandocRuntime(
  wasmBinary: Uint8Array<ArrayBuffer>,
  onOutputLine: (line: string) => void,
): Promise<PandocRuntime> {
  const fileSystem = new Map<string, Inode>();
  const wasi = new WASI(
    RTS_ARGS,
    [],
    [
      new OpenFile(new WasiFile(new Uint8Array(), { readonly: true })),
      ConsoleStdout.lineBuffered(onOutputLine),
      ConsoleStdout.lineBuffered(onOutputLine),
      new PreopenDirectory("/", fileSystem),
    ],
    { debug: false },
  );

  const response = new Response(wasmBinary, {
    headers: { "Content-Type": "application/wasm" },
  });
  const { instance } = await WebAssembly.instantiateStreaming(response, {
    host: pandocHost(() => exports.memory),
    wasi_snapshot_preview1: wasi.wasiImport,
  });
  const exports = instance.exports as PandocExports;
  wasi.initialize({ exports });
  exports.__wasm_call_ctors();
  initHaskellRuntime(exports);

  return {
    convert({ options, stdin, files }) {
      const optionsBytes = encoder.encode(JSON.stringify(options));
      const optionsPtr = writeBytes(exports, optionsBytes);

      const stdout = new WasiFile(new Uint8Array());
      const stderr = new WasiFile(new Uint8Array());
      const warnings = new WasiFile(new Uint8Array());
      fileSystem.clear();
      fileSystem.set(
        "stdin",
        new WasiFile(encoder.encode(stdin), { readonly: true }),
      );
      fileSystem.set("stdout", stdout);
      fileSystem.set("stderr", stderr);
      fileSystem.set("warnings", warnings);
      for (const [name, data] of Object.entries(files)) {
        const bytes = typeof data === "string" ? encoder.encode(data) : data;
        fileSystem.set(name, new WasiFile(bytes, { readonly: true }));
      }
      const outputName = options["output-file"];
      if (outputName !== undefined) {
        fileSystem.set(outputName, new WasiFile(new Uint8Array()));
      }

      exports.convert(optionsPtr, optionsBytes.length);

      const output =
        outputName === undefined ? undefined : fileSystem.get(outputName);
      return {
        stdout: decoder.decode(stdout.data),
        stderr: decoder.decode(stderr.data),
        warningsJson: decoder.decode(warnings.data),
        outputFile:
          output instanceof WasiFile && output.data.length > 0
            ? output.data
            : undefined,
      };
    },
  };
}

function initHaskellRuntime(exports: PandocExports): void {
  const argPtrs = RTS_ARGS.map((arg) => writeCString(exports, arg));
  const argv = exports.malloc(4 * (RTS_ARGS.length + 1));
  const argcPtr = exports.malloc(4);
  const argvPtr = exports.malloc(4);

  const view = new DataView(exports.memory.buffer);
  argPtrs.forEach((ptr, index) => view.setUint32(argv + 4 * index, ptr, true));
  view.setUint32(argv + 4 * RTS_ARGS.length, 0, true);
  view.setUint32(argcPtr, RTS_ARGS.length, true);
  view.setUint32(argvPtr, argv, true);

  exports.hs_init_with_rtsopts(argcPtr, argvPtr);
}

function writeBytes(exports: PandocExports, bytes: Uint8Array): number {
  const ptr = exports.malloc(bytes.length);
  new Uint8Array(exports.memory.buffer).set(bytes, ptr);
  return ptr;
}

function writeCString(exports: PandocExports, text: string): number {
  const bytes = encoder.encode(text);
  const ptr = exports.malloc(bytes.length + 1);
  const memory = new Uint8Array(exports.memory.buffer);
  memory.set(bytes, ptr);
  memory[ptr + bytes.length] = 0;
  return ptr;
}
