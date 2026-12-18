import type { Plugin } from "vite";

const INTERNAL_HTTP = /@effect\/platform-node\/dist\/internal\/http\.js$/;

export function nodeHttpModules(): Plugin {
  let replaced = false;
  return {
    name: "zotlit:node-http-modules",
    enforce: "pre",
    // The renderer exposes stream.promises but not the stream/promises subpath.
    transform(code, id) {
      if (
        !/@effect\/platform-node\/dist\/(?:NodeHttpServer|NodeMultipart)\.js$/.test(
          id,
        )
      )
        return null;
      return code
        .replace(
          'import { pipeline } from "node:stream/promises";',
          'import { promises as streams } from "node:stream"; const { pipeline } = streams;',
        )
        .replace(
          'import * as NodeStreamP from "node:stream/promises";',
          'import { promises as NodeStreamP } from "node:stream";',
        );
    },
    load(id) {
      if (!INTERNAL_HTTP.test(id)) return null;
      replaced = true;
      return `export * as http from "node:http";\nexport * as https from "node:https";\n`;
    },
    buildEnd(error) {
      if (!error && !replaced)
        throw new Error(
          "@effect/platform-node no longer loads node:http from dist/internal/http.js",
        );
    },
  };
}
