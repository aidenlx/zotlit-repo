import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const SQLITE_WASM = "@sqlite.org/sqlite-wasm";
const OUT = fileURLToPath(new URL("../src/trampolines/", import.meta.url));
const browserBuild = pathToFileURL(
  join(dirname(require.resolve(SQLITE_WASM)), "index.mjs"),
).href;

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === SQLITE_WASM
      ? { url: browserBuild, shortCircuit: true }
      : next(specifier, context),
});

const { collectTrampolines } = await import("#collect-trampolines.ts");
const files = await collectTrampolines(
  readFileSync(require.resolve(`${SQLITE_WASM}/sqlite3.wasm`)),
);
mkdirSync(OUT, { recursive: true });
for (const name of readdirSync(OUT))
  if (!files.has(name)) rmSync(join(OUT, name));
for (const [name, content] of files) writeFileSync(join(OUT, name), content);
console.log(`collected ${files.size - 1} trampolines in ${OUT}`);
