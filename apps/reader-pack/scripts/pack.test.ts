import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import manifest from "@zotlit/reader-pack/package.json" with { type: "json" };
import { PACK_INDEX_BYTES, parseIndex } from "@zotlit/resource-pack/format.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { writeContainer } from "@zotlit/scripts/shell/pack-build";

import { readerPackContents } from "./pack.ts";

const rootOf = (name: string) =>
  fileURLToPath(new URL(".", import.meta.resolve(`${name}/package.json`)));
const language = new TextEncoder().encode('{"locale":"zh-CN"}');
const options = {
  pins: parsePackPins(manifest),
  readerEntries: [
    {
      name: "reader-language-zh-cn",
      bytes: language,
      sha256: createHash("sha256").update(language).digest("hex"),
      upstreamVersion: manifest.version,
    },
  ],
  pdfReader: rootOf("@zotlit/pdf-reader"),
  pdfjs: rootOf("@zotlit/pdfjs"),
};

it("packs the Language Pack first and the PDF.js entries as their pins, with each licence", async () => {
  const pack = await writeContainer(await readerPackContents(options));

  const index = parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!;
  expect(index.entries.map(({ name }) => name)).toEqual([
    "reader-language-zh-cn",
    "pdfjs-worker",
    "pdfjs-data",
  ]);
  for (const [name, pin] of Object.entries(options.pins))
    expect((await readPackEntry(bytesRange(pack), { name, ...pin })).ok).toBe(
      true,
    );
  const text = new TextDecoder().decode(pack);
  for (const licence of [
    "Apache License",
    "Foxit standard fonts:",
    "LIBERATION FONT SOFTWARE",
    "OpenJPEG:",
    "JBIG2 decoder (PDFium):",
    "Adobe CMaps:",
  ])
    expect(text).toContain(licence);
});

it("refuses a PDF.js of another version than the pin", async () => {
  await expect(
    readerPackContents({
      ...options,
      pins: {
        ...options.pins,
        "pdfjs-data": { ...options.pins["pdfjs-data"]!, version: "6.0.0" },
      },
    }),
  ).rejects.toThrow('the pin of "pdfjs-data" is 6.0.0');
});
