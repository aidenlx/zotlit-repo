import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { build } from "vite";

import type { ServedFile } from "./bridge.ts";

const root = resolve(import.meta.dirname, "../../../..");
const page = join(import.meta.dirname, "page");
const FOLDERS = {
  /** The PDFs of the Fixture, such as `sandve-2013/sandve-2013.pdf`. */
  "/pdf/": join(root, "packages/scripts/lib/fixture/assets"),
  "/pdfjs/": join(root, "packages/pdfjs/dist"),
};
const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".pdf": "application/pdf",
};

function typeOf(path: string): string {
  return TYPES[extname(path)] ?? "application/octet-stream";
}

/** Builds the page with the Reader core of this worktree, and serves it with the PDFs that it opens. */
export async function pageFiles(): Promise<
  (path: string) => Promise<ServedFile | undefined>
> {
  const reader = createRequire(join(root, "packages/pdf-reader/package.json"));
  const built = await build({
    configFile: false,
    root: page,
    logLevel: "error",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    resolve: { alias: { react: reader.resolve("preact/compat") } },
    build: {
      write: false,
      target: "esnext",
      minify: false,
      rolldownOptions: { input: join(page, "index.html") },
    },
  });
  if (Array.isArray(built) || !("output" in built))
    throw new Error("Vite gave no single build of the page");
  const files = new Map<string, ServedFile>(
    built.output.map((file) => [
      file.fileName === "index.html" ? "/" : `/${file.fileName}`,
      {
        type: typeOf(file.fileName),
        body: file.type === "chunk" ? file.code : file.source,
      },
    ]),
  );
  return async (path) => {
    const file = files.get(path);
    if (file) return file;
    for (const [prefix, folder] of Object.entries(FOLDERS)) {
      if (!path.startsWith(prefix)) continue;
      const source = join(folder, path.slice(prefix.length));
      return existsSync(source)
        ? { type: typeOf(path), body: await readFile(source) }
        : undefined;
    }
    return undefined;
  };
}
