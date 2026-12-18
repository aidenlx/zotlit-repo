import type { ReaderDocument } from "#/core/document/document.ts";
import type {
  DocumentBytes,
  RangedDocumentSource,
  WholeDocumentSource,
} from "#/core/engine/engine.ts";
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from "#/pdfjs.ts";
import { glob, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseSync, Visitor } from "vite";
import { expect, expectTypeOf, it } from "vitest";

type ReturnsBytes<F> = F extends (...args: never[]) => Promise<infer R>
  ? unknown extends R
    ? false
    : Uint8Array<ArrayBuffer> extends R
      ? true
      : false
  : false;

type ByteMethods<T> = T extends object
  ? {
      [K in keyof T]-?: ReturnsBytes<T[K]> extends true ? K : never;
    }[keyof T]
  : never;

const byteAPIs = [
  "read",
  "readBinary",
  "vaultRange",
  "bodyBytes",
  "bytes",
  "copyWhole",
  "getData",
  "saveDocument",
  "extractPages",
  "getSignatureData",
  "getAttachmentContent",
  "getDownloadInfo",
] as const;

it("covers the byte methods of the engine and PDF.js", () => {
  type Methods = ByteMethods<
    | ReaderDocument
    | DocumentBytes
    | RangedDocumentSource
    | WholeDocumentSource
    | PDFDocumentProxy
    | PDFDocumentLoadingTask
  >;
  expectTypeOf<Exclude<Methods, (typeof byteAPIs)[number]>>().toBeNever();
  expectTypeOf<ByteMethods<ReaderDocument["proxy"]>>().toBeNever();
});

it("keeps vault reads and PDF.js byte access at the handle and its callers", async () => {
  const cwd = resolve(import.meta.dirname, "../..");
  const methods = new Set<string>(byteAPIs);
  const calls: string[] = [];
  for await (const file of glob("**/*.{ts,tsx,js,mjs}", {
    cwd,
    exclude: ["generated/**", "**/*test.ts"],
  })) {
    const { program, errors } = parseSync(
      file,
      await readFile(resolve(cwd, file), "utf8"),
    );
    expect(errors, file).toEqual([]);
    const record = (name: string) => {
      if (methods.has(name)) calls.push(`${file} ${name}`);
    };
    new Visitor({
      CallExpression({ callee }) {
        if (callee.type === "Identifier" && callee.name !== "read")
          record(callee.name);
        if (callee.type !== "MemberExpression") return;
        const { property, computed } = callee;
        if (!computed && property.type === "Identifier") record(property.name);
        if (property.type === "Literal" && typeof property.value === "string")
          record(property.value);
      },
      ImportSpecifier({ imported, local }) {
        if (imported.type === "Identifier" && imported.name !== local.name)
          record(imported.name);
      },
    }).visit(program);
  }
  expect(calls.sort()).toEqual([
    "core/document/document.ts bytes",
    "core/engine/engine.ts copyWhole",
    "core/engine/engine.ts getData",
    "core/engine/engine.ts read",
    "core/engine/engine.ts read",
    "core/subpath/legacy-selection.ts bytes",
    "obsidian/front-first.ts read",
    "obsidian/legacy-text.ts bytes",
    "obsidian/ranges.ts bodyBytes",
    "obsidian/ranges.ts read",
    "obsidian/ranges.ts vaultRange",
    "obsidian/ranges.ts vaultRange",
    "obsidian/source-reads.ts read",
    "obsidian/source.ts read",
    "obsidian/source.ts read",
    "obsidian/source.ts read",
    "obsidian/source.ts readBinary",
    "obsidian/source.ts vaultRange",
  ]);
});
