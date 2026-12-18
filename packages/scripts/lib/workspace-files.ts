import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const git = (root: string, args: readonly string[]) =>
  execFileSync("git", ["ls-files", "-z", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter(Boolean);

export function filesWithIgnored(root: string, dir = ""): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (!entry.isDirectory()) return [path];
      return entry.name === "node_modules" || entry.name === ".git"
        ? []
        : filesWithIgnored(root, path);
    },
  );
}

export function listFiles(root: string): string[] {
  let files: string[];
  try {
    files = git(root, ["--cached", "--others", "--exclude-standard"]);
  } catch {
    return filesWithIgnored(root);
  }
  const deleted = new Set(git(root, ["--deleted"]));
  return deleted.size === 0
    ? files
    : files.filter((file) => !deleted.has(file));
}

interface FastGlob {
  readonly memory: { readonly buffer: ArrayBuffer };
  scratch(): number;
  scratch_size(): number;
  glob_match(globLength: number, pathLength: number): number;
  glob_validate(globLength: number): number;
}

declare const WebAssembly: {
  readonly Module: new (bytes: Uint8Array) => object;
  readonly Instance: new (module: object) => { readonly exports: FastGlob };
};

let fastGlob: FastGlob | undefined;
function loadFastGlob(): FastGlob {
  fastGlob ??= new WebAssembly.Instance(
    new WebAssembly.Module(
      readFileSync(createRequire(import.meta.url).resolve("#fast-glob.wasm")),
    ),
  ).exports;
  return fastGlob;
}

const encoder = new TextEncoder();

function writeScratch(wasm: FastGlob, ...parts: readonly Uint8Array[]): void {
  const size = parts.reduce((total, part) => total + part.length, 0);
  if (size > wasm.scratch_size())
    throw new RangeError(
      `zotlit-check: a glob and a path exceed ${wasm.scratch_size()} bytes.`,
    );
  const scratch = new Uint8Array(wasm.memory.buffer, wasm.scratch(), size);
  let at = 0;
  for (const part of parts) {
    scratch.set(part, at);
    at += part.length;
  }
}

/** Why oxlint would reject the glob at config load (fast_glob::validate), or undefined for a valid glob. */
export function invalidGlobReason(glob: string): string | undefined {
  const wasm = loadFastGlob();
  const encoded = encoder.encode(glob);
  writeScratch(wasm, encoded);
  const length = wasm.glob_validate(encoded.length);
  return length === 0
    ? undefined
    : new TextDecoder().decode(
        new Uint8Array(wasm.memory.buffer, wasm.scratch(), length),
      );
}

/**
 * oxlint's overrides matching: the fast-glob crate that oxlint pins, after the
 * normalisation of GlobSet::new in oxc crates/oxc_config/src/glob_set.rs
 * (a leading "./" is dropped, and a glob with no slash gets a leading "**"
 * part).
 */
export function oxlintGlobMatcher(
  globs: readonly string[],
): (path: string) => boolean {
  const wasm = loadFastGlob();
  const patterns = globs.map((glob) => {
    if (glob.startsWith("./")) return encoder.encode(glob.slice(2));
    return encoder.encode(glob.includes("/") ? glob : `**/${glob}`);
  });
  return (path) => {
    const encoded = encoder.encode(path);
    return patterns.some((pattern) => {
      writeScratch(wasm, pattern, encoded);
      return wasm.glob_match(pattern.length, encoded.length) === 1;
    });
  };
}
