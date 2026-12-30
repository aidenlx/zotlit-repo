import { copyFile, readFile, writeFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build, parseSync } from "vite";

export const HOST_MODULES = [
  "obsidian",
  "electron",
  "@electron/remote",
  "@codemirror/autocomplete",
  "@codemirror/collab",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
  "@lezer/common",
  "@lezer/highlight",
  "@lezer/lr",
  ...[...builtinModules, "original-fs", "original-fs/promises"].flatMap(
    (name) => [name, `node:${name}`],
  ),
];

/**
 * Writes `main.js` and `styles.css` into `outDir`.
 *
 * @param {object} options
 * @param {string} options.entry the module whose default export is the plugin class.
 * @param {string} options.styles the bundle package's stylesheet.
 * @param {string} options.notices the licence notices of the bundled packages. Obsidian installs only main.js, manifest.json and styles.css, so they go into main.js as a comment, after the minifier, which drops comments.
 * @param {string} options.outDir the folder Obsidian loads the plugin from.
 * @param {Record<string, string>} [options.alias] module names to resolve to a file.
 */
export async function buildPlugin({
  entry,
  styles,
  notices,
  outDir,
  alias = {},
}) {
  const result = await build({
    configFile: false,
    envDir: false,
    root: dirname(entry),
    mode: "production",
    logLevel: "warn",
    publicDir: false,
    resolve: { alias },
    plugins: [lazyBuiltins()],
    build: {
      write: false,
      copyPublicDir: false,
      reportCompressedSize: false,
      minify: true,
      sourcemap: false,
      target: "es2025",
      lib: { entry, formats: ["cjs"], fileName: () => "main.js" },
      rolldownOptions: {
        external: HOST_MODULES,
        output: { strictExecutionOrder: true, codeSplitting: false },
      },
    },
  });
  const files = (Array.isArray(result) ? result : [result]).flatMap((output) =>
    "output" in output ? output.output : [],
  );
  const [main, ...others] = files;
  if (main?.type !== "chunk" || others.length > 0) {
    throw new Error("The build must produce one file, main.js.");
  }
  const notice = (await readFile(notices, "utf8"))
    .replaceAll("*/", "*\\/")
    .replaceAll("©", "(c)")
    .replaceAll(/[“”]/g, '"');
  await writeFile(
    join(outDir, "main.js"),
    asciiOnly(`/*\n${notice}*/\n${main.code}`),
  );
  await copyFile(styles, join(outDir, "styles.css"));
}

const BUILTIN_REQUIRE = /^let ([\w$]+) = require\("(node:[\w/]+)"\);\n/gm;
const BUILTIN_INTEROP = /^([\w$]+) = (__toESM[\w$]*)\(\1(, 1)?\);\n/gm;
const BARE_BUILTIN_REQUIRE = /^require\("node:[\w/]+"\);\n/gm;

/**
 * Rolldown writes the `require` of each external at the top of the chunk,
 * and the `__toESM` interop of a binding that needs one on a later line.
 *
 * @returns {import("vite").Plugin}
 */
function lazyBuiltins() {
  return {
    name: "lazy-builtins",
    renderChunk(code) {
      /** @type {[start: number, end: number, text: string][]} */
      const edits = [];
      const requires = [...code.matchAll(BUILTIN_REQUIRE)];
      /** @type {Map<string, string>} */
      const ids = new Map(requires.map(([, name, id]) => [name, id]));
      /** @type {Map<string, string>} */
      const interops = new Map();
      for (const match of code.matchAll(BUILTIN_INTEROP)) {
        const [line, name, interop, flag = ""] = match;
        if (!ids.has(name)) continue;
        interops.set(name, `${interop}(require("${ids.get(name)}")${flag})`);
        edits.push([match.index, match.index + line.length, ""]);
      }
      for (const match of requires) {
        const [line, name, id] = match;
        const load = interops.get(name) ?? `require("${id}")`;
        edits.push([
          match.index,
          match.index + line.length,
          `let ${name}$m;\nconst ${name} = { get m() { return ${name}$m ??= ${load}; } };\n`,
        ]);
      }
      if (ids.size === 0) return null;
      for (const match of code.matchAll(BARE_BUILTIN_REQUIRE))
        edits.push([match.index, match.index + match[0].length, ""]);
      const lines = [...edits];
      /**
       * Reads each use of a binding through its getter.
       *
       * @param {any} node an ESTree node.
       * @param {any} parent the node that holds it.
       * @param {string} key the property of `parent` that holds it.
       */
      const visit = (node, parent, key) => {
        if (node.type === "Identifier" && ids.has(node.name)) {
          const isName =
            key === (parent.type === "MemberExpression" ? "property" : "key") &&
            !parent.computed;
          const inLine = lines.some(
            ([start, end]) => start <= node.start && node.start < end,
          );
          if (!isName && !inLine) edits.push([node.end, node.end, ".m"]);
          return;
        }
        for (const [childKey, child] of Object.entries(node)) {
          for (const item of Array.isArray(child) ? child : [child])
            if (typeof item?.type === "string") visit(item, node, childKey);
        }
      };
      const parsed = parseSync("chunk.js", code);
      const [error] = parsed.errors;
      if (error !== undefined) throw new Error(error.message);
      visit(parsed.program, {}, "");
      edits.sort(([a], [b]) => a - b);
      let lazy = "";
      let at = 0;
      for (const [start, end, text] of edits) {
        lazy += code.slice(at, start) + text;
        at = end;
      }
      return { code: lazy + code.slice(at), map: null };
    },
  };
}

/**
 * `code` with each character outside ASCII written as a `\uXXXX` escape.
 * V8 keeps a script that is all ASCII as a one-byte string, half the size of
 * the two-byte string one other character forces on the whole file, so
 * Obsidian reads and compiles `main.js` faster at every start. The minified
 * code holds such characters in string, template and regular expression
 * literals, where the escape means the same character.
 *
 * @param {string} code
 */
function asciiOnly(code) {
  return code.replaceAll(
    /[\u0080-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

if (process.argv[1] === import.meta.filename) {
  const root = dirname(import.meta.dirname);
  const manifestPath = join(root, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const [bundle, ...others] = Object.keys(manifest.dependencies ?? {});
  if (!bundle || others.length > 0) {
    throw new Error(
      "package.json must list one dependency: the plugin's bundle package.",
    );
  }
  const { resolve } = createRequire(manifestPath);
  await buildPlugin({
    entry: join(root, "src/main.ts"),
    styles: resolve(`${bundle}/styles.css`),
    notices: resolve(`${bundle}/THIRD-PARTY-NOTICES.txt`),
    outDir: root,
  });
}
