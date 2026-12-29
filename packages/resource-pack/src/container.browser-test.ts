import type { RangeFetch } from "#local-range.ts";
import type { AcceptedEntry } from "#pins.ts";
import type { ReadRange } from "#reader.ts";

import { regex } from "@zotlit/config/regex";

import { fetchRange } from "#fetch-range.ts";
import { PACK_INDEX_BYTES, parseIndex } from "#format.ts";
import { applyObsidianInstall } from "#obsidian/install.ts";
import { bytesRange, readPackEntry } from "#reader.ts";
import { sha256Hex } from "#sha256.ts";
import { writePack } from "#writer.ts";

const RANGE = regex("^bytes=(?<start>\\d+)-(?<end>\\d+)$");

function noise(length: number, seed: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  let state = seed;
  for (let index = 0; index < length; index++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes[index] = state >>> 24;
  }
  return bytes;
}

const ALPHA = new TextEncoder().encode("\0asm alpha ".repeat(40));
const BETA = noise(300_000, 42);

async function accepted(
  name: string,
  bytes: Uint8Array,
  version: string,
): Promise<AcceptedEntry> {
  return { name, version, sha256: await sha256Hex(bytes) };
}

async function fixturePack(compat?: number): Promise<Uint8Array<ArrayBuffer>> {
  return writePack({
    compat,
    notice: "alpha: MIT, https://example.invalid/alpha",
    entries: [
      {
        name: "alpha",
        bytes: ALPHA,
        sha256: await sha256Hex(ALPHA),
        upstreamVersion: "2.4.0",
      },
      {
        name: "beta",
        bytes: BETA,
        sha256: await sha256Hex(BETA),
        upstreamVersion: "3.54.1-build1",
      },
    ],
  });
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const bytesOf = (value: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(value);

function same(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

async function outcome(
  read: ReadRange,
  entry: AcceptedEntry,
  source: Uint8Array,
): Promise<string> {
  const result = await readPackEntry(read, entry);
  if (!result.ok) return result.failure.kind;
  return same(result.bytes, source) ? "same" : "different";
}

const alphaAccepted = () => accepted("alpha", ALPHA, "2.4.0");

async function both(read: ReadRange) {
  return {
    alpha: await outcome(read, await alphaAccepted(), ALPHA),
    beta: await outcome(
      read,
      await accepted("beta", BETA, "3.54.1-build1"),
      BETA,
    ),
  };
}

type Fetch = RangeFetch;

function rangeOf(init: Parameters<Fetch>[1]): { start: number; end: number } {
  const match = RANGE.exec(init.headers.Range);
  if (!match) throw new Error(`Unexpected Range header ${init.headers.Range}`);
  return { start: Number(match.groups.start), end: Number(match.groups.end) };
}

function toEndOfFile(pack: Uint8Array<ArrayBuffer>): Fetch {
  return async (_url, init) => {
    const { start, end } = rangeOf(init);
    return new Response(new Blob([pack.subarray(start)]).stream(), {
      status: 206,
      headers: {
        "Content-Range": `bytes ${start}-${end}/${pack.length}`,
      },
    });
  };
}

function rangeAs200(pack: Uint8Array<ArrayBuffer>): Fetch {
  return async (_url, init) => {
    const { start, end } = rangeOf(init);
    return new Response(new Blob([pack.subarray(start, end + 1)]).stream(), {
      status: 200,
    });
  };
}

function fullFile(pack: Uint8Array<ArrayBuffer>): Fetch {
  return async () => new Response(new Blob([pack]).stream(), { status: 200 });
}

export interface ContainerCase {
  readonly name: string;
  readonly run: () => Promise<unknown>;
  readonly expected: unknown;
}

export const cases: readonly ContainerCase[] = [
  {
    name: "reads every entry back byte for byte after Obsidian's install-time changes",
    run: async () => {
      const shipped = text(await fixturePack());
      const installed = applyObsidianInstall(
        `${shipped}//# sourceMappingURL=data:application/json;base64,e30=\n`,
      );
      return {
        tail: installed.endsWith("\n/* nosourcemap */"),
        sourceMapLine: installed.includes("sourceMappingURL"),
        ...(await both(bytesRange(bytesOf(installed)))),
      };
    },
    expected: { tail: true, sourceMapLine: false, alpha: "same", beta: "same" },
  },
  {
    name: "reads an entry that records no version when its bytes have the accepted hash",
    run: async () =>
      outcome(
        bytesRange(
          await writePack({
            entries: [
              { name: "alpha", bytes: ALPHA, sha256: await sha256Hex(ALPHA) },
            ],
          }),
        ),
        await alphaAccepted(),
        ALPHA,
      ),
    expected: "same",
  },
  {
    name: "refuses bytes without the accepted hash as too old, too new or damaged by the entry's version",
    run: async () => {
      const read = bytesRange(await fixturePack());
      const other = (version: string) => accepted("alpha", BETA, version);
      return {
        acceptedVersion: await outcome(read, await other("2.4.0"), ALPHA),
        newerAccepted: await outcome(read, await other("2.10.0"), ALPHA),
        olderAccepted: await outcome(read, await other("2.3.9"), ALPHA),
        newerBuildAccepted: await outcome(
          read,
          await accepted("beta", ALPHA, "3.54.1-build10"),
          BETA,
        ),
        noVersion: await outcome(
          bytesRange(
            await writePack({
              entries: [
                { name: "alpha", bytes: ALPHA, sha256: await sha256Hex(ALPHA) },
              ],
            }),
          ),
          await other("2.4.0"),
          ALPHA,
        ),
      };
    },
    expected: {
      acceptedVersion: "entry-damaged",
      newerAccepted: "entry-older",
      olderAccepted: "entry-newer",
      newerBuildAccepted: "entry-older",
      noVersion: "entry-older",
    },
  },
  {
    name: "refuses bytes without the accepted hash as damaged when the entry's version is not a version, and orders an earlier form of the version",
    run: async () => {
      const recorded = async (upstreamVersion: string) =>
        bytesRange(
          await writePack({
            entries: [
              {
                name: "beta",
                bytes: ALPHA,
                sha256: await sha256Hex(ALPHA),
                upstreamVersion,
              },
            ],
          }),
        );
      const engine = await accepted("beta", BETA, "3.54.1-search1.5");
      return {
        notAVersion: await outcome(await recorded("garbage"), engine, BETA),
        earlierForm: await outcome(
          await recorded("3.54.1-build1"),
          engine,
          BETA,
        ),
      };
    },
    expected: { notAVersion: "entry-damaged", earlierForm: "entry-older" },
  },
  {
    name: "orders a pre-release before its release and pre-releases by their numbers, as the versions of the Resource Pack run",
    run: async () => {
      const recorded = async (upstreamVersion: string) =>
        bytesRange(
          await writePack({
            entries: [
              {
                name: "beta",
                bytes: ALPHA,
                sha256: await sha256Hex(ALPHA),
                upstreamVersion,
              },
            ],
          }),
        );
      const pin = (version: string) => accepted("beta", BETA, version);
      return {
        betaUnderRelease: await outcome(
          await recorded("1.0.0-beta.2"),
          await pin("1.0.0"),
          BETA,
        ),
        releaseOverBeta: await outcome(
          await recorded("1.0.0"),
          await pin("1.0.0-beta.2"),
          BETA,
        ),
        beta2UnderBeta10: await outcome(
          await recorded("1.0.0-beta.2"),
          await pin("1.0.0-beta.10"),
          BETA,
        ),
        beta10OverBeta2: await outcome(
          await recorded("1.0.0-beta.10"),
          await pin("1.0.0-beta.2"),
          BETA,
        ),
      };
    },
    expected: {
      betaUnderRelease: "entry-older",
      releaseOverBeta: "entry-newer",
      beta2UnderBeta10: "entry-older",
      beta10OverBeta2: "entry-newer",
    },
  },
  {
    name: "takes the hash from ZotLit, and not from the pack index",
    run: async () => {
      const pack = await fixturePack();
      const head = text(pack.subarray(0, PACK_INDEX_BYTES));
      const alpha = parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!.entries[0]!;
      const at = head.indexOf(alpha.sha256);
      pack.set(bytesOf("0".repeat(64)), at);
      return outcome(bytesRange(pack), await alphaAccepted(), ALPHA);
    },
    expected: "same",
  },
  {
    name: "states the compatibility integer and each entry's name, offset, length and pinned SHA-256 on line 1",
    run: async () => {
      const pack = await fixturePack();
      const index = parseIndex(pack.subarray(0, PACK_INDEX_BYTES));
      return {
        firstLineBytes: pack.indexOf(0x0a) + 1,
        compat: index?.compat,
        names: index?.entries.map((entry) => entry.name),
        pinnedHash:
          index?.entries[0]?.sha256 === (await alphaAccepted()).sha256,
      };
    },
    expected: {
      firstLineBytes: 4096,
      compat: 1,
      names: ["alpha", "beta"],
      pinnedHash: true,
    },
  },
  {
    name: "is a script that exports an empty Obsidian plugin class",
    run: async () => {
      class Plugin {}
      const module: { exports: unknown } = { exports: {} };
      // oxlint-disable-next-line typescript/no-implied-eval -- the case proves that the pack text runs as the CommonJS module Obsidian loads
      const pack = new Function(
        "require",
        "module",
        "exports",
        text(await fixturePack()),
      );
      Reflect.apply(pack, undefined, [
        (id: string) => (id === "obsidian" ? { Plugin } : undefined),
        module,
        module.exports,
      ]);
      const exported = module.exports;
      return {
        extendsPlugin:
          typeof exported === "function" &&
          exported.prototype instanceof Plugin,
        ownMembers:
          typeof exported === "function"
            ? Object.getOwnPropertyNames(exported.prototype)
            : null,
      };
    },
    expected: { extendsPlugin: true, ownMembers: ["constructor"] },
  },
  {
    name: "refuses bytes that differ from the pin",
    run: () =>
      writePack({
        entries: [{ name: "alpha", bytes: ALPHA, sha256: "0".repeat(64) }],
      }).then(
        () => "written",
        (error: unknown) => (error instanceof Error ? error.message : "thrown"),
      ),
    expected: `The bytes of "alpha" hash to 07b86ba2ac4bb438e4fecf504b3ccd0dbd338c12ae0322dee4dbeb2f05b8036d, and its pin is ${"0".repeat(64)}`,
  },
  {
    name: "refuses an entry with a changed byte as damaged, and reads the other entry",
    run: async () => {
      const pack = await fixturePack();
      const beta = parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!.entries[1]!;
      const at = beta.offset + 1000;
      pack[at] = pack[at] === 0x41 ? 0x42 : 0x41;
      return both(bytesRange(pack));
    },
    expected: { alpha: "same", beta: "entry-damaged" },
  },
  {
    name: "refuses a pack with converted line endings as damaged",
    run: async () =>
      both(
        bytesRange(bytesOf(text(await fixturePack()).replaceAll("\n", "\r\n"))),
      ),
    expected: { alpha: "entry-damaged", beta: "entry-damaged" },
  },
  {
    name: "refuses a pack cut short by a sync tool as damaged",
    run: async () => {
      const pack = await fixturePack();
      return both(bytesRange(pack.slice(0, pack.length - 200_000)));
    },
    expected: { alpha: "same", beta: "entry-damaged" },
  },
  {
    name: "tells a pack that is too old from one that is too new",
    run: async () => ({
      lower: await outcome(
        bytesRange(await fixturePack(0)),
        await alphaAccepted(),
        ALPHA,
      ),
      higher: await outcome(
        bytesRange(await fixturePack(2)),
        await alphaAccepted(),
        ALPHA,
      ),
    }),
    expected: { lower: "pack-outdated", higher: "plugin-outdated" },
  },
  {
    name: "reports an entry the pack does not hold as missing",
    run: async () =>
      outcome(
        bytesRange(await fixturePack()),
        await accepted("pandoc-engine", ALPHA, "3.10"),
        ALPHA,
      ),
    expected: "entry-missing",
  },
  {
    name: "reports a file that is not a pack, and a read that fails, as unreadable",
    run: async () => ({
      otherPlugin: await outcome(
        bytesRange(bytesOf("module.exports = class {};\n".repeat(400))),
        await alphaAccepted(),
        ALPHA,
      ),
      emptyFile: await outcome(
        bytesRange(new Uint8Array()),
        await alphaAccepted(),
        ALPHA,
      ),
      failedRead: await outcome(
        () => Promise.reject(new Error("EIO")),
        await alphaAccepted(),
        ALPHA,
      ),
      serverError: await outcome(
        fetchRange("pack", {
          fetch: async () => new Response(null, { status: 500 }),
        }),
        await alphaAccepted(),
        ALPHA,
      ),
    }),
    expected: {
      otherPlugin: "pack-unreadable",
      emptyFile: "pack-unreadable",
      failedRead: "pack-unreadable",
      serverError: "pack-unreadable",
    },
  },
  {
    name: "reports a pack file the host does not find as absent",
    run: async () =>
      outcome(
        fetchRange("pack", {
          fetch: async () => new Response(null, { status: 404 }),
        }),
        await alphaAccepted(),
        ALPHA,
      ),
    expected: "pack-absent",
  },
  {
    name: "gives the same bytes from a 206 answer that runs to the end of the file, from a 200 answer with the full file, and from a 200 answer with the range",
    run: async () => {
      const pack = bytesOf(applyObsidianInstall(text(await fixturePack())));
      return {
        toEndOfFile: await both(
          fetchRange("pack", { fetch: toEndOfFile(pack) }),
        ),
        fullFile: await both(fetchRange("pack", { fetch: fullFile(pack) })),
        rangeAs200: await both(fetchRange("pack", { fetch: rangeAs200(pack) })),
      };
    },
    expected: {
      toEndOfFile: { alpha: "same", beta: "same" },
      fullFile: { alpha: "same", beta: "same" },
      rangeAs200: { alpha: "same", beta: "same" },
    },
  },
  {
    name: "refuses an answer whose Content-Range is for another range",
    run: async () => {
      const pack = await fixturePack();
      return outcome(
        fetchRange("pack", {
          fetch: async (_url, init) => {
            const { start } = rangeOf(init);
            return new Response(new Blob([pack.subarray(start)]).stream(), {
              status: 206,
              headers: { "Content-Range": "bytes 8192-12287/99999" },
            });
          },
        }),
        await alphaAccepted(),
        ALPHA,
      );
    },
    expected: "pack-unreadable",
  },
  {
    name: "reads through the host's own fetch",
    run: async () => {
      using stack = new DisposableStack();
      const url = stack.adopt(
        URL.createObjectURL(new Blob([await fixturePack()])),
        (objectUrl) => URL.revokeObjectURL(objectUrl),
      );
      return await both(fetchRange(url));
    },
    expected: { alpha: "same", beta: "same" },
  },
];

export async function run(): Promise<Record<string, unknown>> {
  const outcomes: Record<string, unknown> = {};
  for (const { name, run: runCase } of cases) outcomes[name] = await runCase();
  return outcomes;
}
