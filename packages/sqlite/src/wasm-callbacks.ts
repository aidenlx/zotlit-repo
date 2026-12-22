import type { Sqlite3Static } from "@sqlite.org/sqlite-wasm";

import { MissingTrampolineError } from "./errors.ts";

export interface SqliteWasmTrampolines {
  readonly hook: () => () => void;
}

type WasmUtil = Sqlite3Static["wasm"];
type Installer = (target: WasmUtil) => void;
type Callback = (...args: never[]) => unknown;

const INSTALLER = "WhWasmUtilInstaller";

export function trampolineKey(signature: string): string {
  const params =
    signature[1] === "(" && signature.endsWith(")")
      ? signature.slice(2, -1)
      : signature.slice(1);
  const type = (letter: string) => ("pPs".includes(letter) ? "i" : letter);
  return `${type(signature.charAt(0))}(${params.split("").map(type).join("")})`;
}

export function trampolinesFrom(
  modules: ReadonlyMap<string, WebAssembly.Module>,
): SqliteWasmTrampolines {
  return {
    hook() {
      let installer: Installer | undefined;
      const set = (install: Installer) => {
        installer = (target) => {
          install(target);
          target.jsFuncToWasm = ((func: Callback, signature: string) => {
            const key = trampolineKey(signature);
            const module = modules.get(key);
            if (!module) throw new MissingTrampolineError(signature, key);
            return new WebAssembly.Instance(module, { e: { f: func } }).exports
              .f;
          }) as WasmUtil["jsFuncToWasm"];
        };
      };
      Object.defineProperty(globalThis, INSTALLER, {
        configurable: true,
        get: () => installer,
        set,
      });
      return () => {
        if (Object.getOwnPropertyDescriptor(globalThis, INSTALLER)?.set === set)
          Reflect.deleteProperty(globalThis, INSTALLER);
      };
    },
  };
}
