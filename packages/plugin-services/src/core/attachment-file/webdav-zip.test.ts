import { describe, expect, it } from "@effect/vitest";
import { deflateRawSync } from "node:zlib";

import { zipOf } from "./__fixtures__/zip.ts";
import type { ZipPlan } from "./webdav-zip.ts";
import { entryReader, zipPlanOf } from "./webdav-zip.ts";

const LIMIT = 1_000_000;
const PDF = new TextEncoder().encode(
  "%PDF-1.7 a PDF in a ZIP on a WebDAV server ".repeat(40),
);

const planOf = (zip: Uint8Array, tail = zip.length, limit = LIMIT) =>
  zipPlanOf(zip.subarray(zip.length - tail), zip.length, limit);

/** The plan of a ZIP that the test makes readable. */
function planned(zip: Uint8Array): ZipPlan {
  const plan = planOf(zip);
  if (plan.kind !== "plan") throw new Error(`no plan: ${plan.kind}`);
  return plan;
}

/** The entry's data, read from the span in pieces of `piece` bytes. */
function dataOf(zip: Uint8Array<ArrayBuffer>, plan: ZipPlan, piece: number) {
  const read = entryReader(plan);
  const parts: number[] = [];
  for (let at = plan.span.start; at < plan.span.end; at += piece) {
    const found = read(zip.subarray(at, Math.min(plan.span.end, at + piece)));
    if (!(found instanceof Uint8Array)) return found;
    parts.push(...found);
  }
  return Uint8Array.from(parts);
}

describe("zipPlanOf and entryReader", () => {
  it("plans a STORE entry and reads its bytes in pieces of any size", () => {
    const zip = zipOf([{ bytes: PDF }], { comment: 300 });
    const plan = planned(zip);
    expect(plan.entry).toEqual({
      method: "store",
      compressedSize: PDF.length,
      size: PDF.length,
      localHeaderOffset: 0,
    });
    for (const piece of [1, 7, 30, 4096])
      expect(dataOf(zip, plan, piece)).toEqual(PDF);
  });

  it("plans a DEFLATE entry and reads its compressed bytes", () => {
    const zip = zipOf([{ bytes: PDF, method: 8 }]);
    const plan = planned(zip);
    expect(plan.entry.method).toBe("deflate");
    expect(dataOf(zip, plan, 13)).toEqual(new Uint8Array(deflateRawSync(PDF)));
  });

  it("reads an entry with a data descriptor by the sizes of its directory", () => {
    const zip = zipOf([{ bytes: PDF, method: 8, flags: 0x8 }]);
    const plan = planned(zip);
    expect(dataOf(zip, plan, 64)).toEqual(new Uint8Array(deflateRawSync(PDF)));
  });

  it("reads an entry whose name is in another encoding than UTF-8, and one with a long local extra field", () => {
    const cp437 = Uint8Array.from([
      0x82, 0x74, 0x75, 0x64, 0x65, 0x2e, 0x70, 0x64, 0x66,
    ]);
    for (const entry of [
      { bytes: PDF, name: cp437 },
      { bytes: PDF, localExtra: 200 },
    ]) {
      const zip = zipOf([entry]);
      const plan = planned(zip);
      expect(dataOf(zip, plan, 16)).toEqual(PDF);
    }
  });

  it("refuses each ZIP it does not read whole, by its kind", () => {
    const one = (
      entry: Partial<Parameters<typeof zipOf>[0][number]>,
      options = {},
    ) => planOf(zipOf([{ bytes: PDF, ...entry }], options)).kind;
    const several = zipOf([{ bytes: PDF }, { bytes: PDF, name: "page.html" }]);
    expect({
      garbage: planOf(PDF).kind,
      several: planOf(several),
      zip64Locator: one({}, { zip64Locator: true }),
      zip64Size: one({
        centralSizes: { size: 0xffffffff, compressed: 0xffffffff },
      }),
      encrypted: one({ flags: 0x1 }),
      strong: one({ flags: 0x40 }),
      bzip2: one({ method: 12 }),
      storeSizes: one({ centralSizes: { size: PDF.length + 1 } }),
      tooLarge: planOf(zipOf([{ bytes: PDF }]), undefined, PDF.length - 1),
      headerOutside: one({ localHeaderOffset: 900_000 }),
      directoryOutside: one({}, { directoryOffset: 900_000 }),
      noEntries: one({}, { endEntries: 0 }),
      directoryBeforeTail: planOf(zipOf([{ bytes: PDF }]), 40).kind,
    }).toEqual({
      garbage: "no-directory",
      several: { kind: "several-entries", entries: 2 },
      zip64Locator: "zip64",
      zip64Size: "zip64",
      encrypted: "encrypted",
      strong: "encrypted",
      bzip2: "method",
      storeSizes: "disagrees",
      tooLarge: { kind: "too-large", size: PDF.length },
      headerOutside: "outside",
      directoryOutside: "outside",
      noEntries: "no-directory",
      directoryBeforeTail: "no-directory",
    });
  });

  it("refuses a local header that is not the planned entry's", () => {
    const read = (entry: Partial<Parameters<typeof zipOf>[0][number]>) => {
      const zip = zipOf([{ bytes: PDF, ...entry }]);
      const plan = planOf(zip);
      if (plan.kind !== "plan") return plan.kind;
      const found = dataOf(zip, plan, 1024);
      return found instanceof Uint8Array ? "read" : found.kind;
    };
    expect({
      method: read({ localMethod: 8 }),
      sizes: read({ localSizes: { size: 5 } }),
      encrypted: read({ localFlags: 0x1 }),
      notAHeader: read({ localHeaderOffset: 1 }),
    }).toEqual({
      method: "disagrees",
      sizes: "disagrees",
      encrypted: "encrypted",
      notAHeader: "outside",
    });
  });

  it("refuses a local header whose name and extra field reach past the entry's span", () => {
    const zip = zipOf([{ bytes: PDF }]);
    new DataView(zip.buffer).setUint16(28, 0xff_ff, true);
    const found = dataOf(zip, planned(zip), 1024);
    expect(found instanceof Uint8Array ? "read" : found).toEqual({
      kind: "outside",
    });
  });
});
