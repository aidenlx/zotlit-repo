import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { readFileSync } from "node:fs";

import {
  jiebaVersionRefusal,
  LEGACY_PACK_JIEBA_VERSION,
  makeSegmenterSwitch,
} from "./segmenter-switch.ts";
import { JIEBA_WASM_VERSION } from "./segmenter.ts";

const TITLE = "中华人民共和国宪法研究";
const ENTRY = "jieba_rs_wasm_bg.wasm";
const INVALID = { url: "invalid.zip", entry: ENTRY, version: "invalid" };
const VALID = { url: "valid.zip", entry: ENTRY, version: "valid" };

const jieba = readFileSync(
  new URL(ENTRY, import.meta.resolve("jieba-wasm/web")),
);

function segmenterSwitch() {
  const emptyModule = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  return makeSegmenterSwitch({
    read: ({ version }) =>
      Effect.succeed({
        bytes: version === VALID.version ? jieba : emptyModule,
        upstreamVersion: JIEBA_WASM_VERSION,
      }),
  });
}

it.effect(
  "keeps the working Chinese Segmenter active when a different binary arrives",
  () =>
    Effect.gen(function* () {
      const snapshots = yield* Effect.gen(function* () {
        const segmenter = segmenterSwitch();
        const before = yield* segmenter.resolve(VALID);
        const replacement = yield* segmenter.resolve(INVALID);
        return {
          status: yield* segmenter.status,
          words: (replacement ?? before)?.words(TITLE),
        };
      });

      expect(snapshots.status).toEqual({
        kind: "ready",
        version: VALID.version,
      });
      expect(snapshots.words).toContain("华人");
    }),
);

it.effect(
  "uses the first Chinese Segmenter when a different binary arrives after pack removal",
  () =>
    Effect.gen(function* () {
      const snapshots = yield* Effect.gen(function* () {
        const segmenter = segmenterSwitch();
        yield* segmenter.resolve(VALID);
        const fallback = yield* segmenter.resolve(null);
        const absent = yield* segmenter.status;
        const replacement = yield* segmenter.resolve(INVALID);
        return {
          absent,
          fallbackWords: fallback?.words(TITLE),
          status: yield* segmenter.status,
          words: replacement?.words(TITLE),
        };
      });

      expect(snapshots.absent).toEqual({ kind: "pack-absent" });
      expect(snapshots.fallbackWords).toBeDefined();
      expect(snapshots.fallbackWords).not.toContain("华人");
      expect(snapshots.status).toEqual({
        kind: "ready",
        version: VALID.version,
      });
      expect(snapshots.words).toContain("华人");
    }),
);

it.effect("a matching recorded version starts the Chinese Segmenter", () =>
  Effect.gen(function* () {
    const segmenter = segmenterSwitch();
    const ready = yield* segmenter.resolve(VALID);

    expect(yield* segmenter.status).toEqual({
      kind: "ready",
      version: VALID.version,
    });
    expect(ready?.words(TITLE)).toContain("华人");
  }),
);

it.effect(
  "a pack without a recorded version starts the Chinese Segmenter",
  () =>
    Effect.gen(function* () {
      const segmenter = makeSegmenterSwitch({
        read: () =>
          Effect.succeed({ bytes: jieba, upstreamVersion: undefined }),
      });
      yield* segmenter.resolve(VALID);

      expect(yield* segmenter.status).toEqual({
        kind: "ready",
        version: VALID.version,
      });
    }),
);

it.effect("a pack built for a newer jieba-wasm asks for a ZotLit update", () =>
  Effect.gen(function* () {
    const segmenter = makeSegmenterSwitch({
      read: () => Effect.succeed({ bytes: jieba, upstreamVersion: "99.0.0" }),
    });

    expect(yield* segmenter.resolve(VALID)).toBeUndefined();
    expect(yield* segmenter.status).toEqual({
      kind: "plugin-outdated",
    });
  }),
);

it.effect(
  "a mismatched pack after a working one falls back to Intl.Segmenter",
  () =>
    Effect.gen(function* () {
      let upstreamVersion: string = JIEBA_WASM_VERSION;
      const segmenter = makeSegmenterSwitch({
        read: () => Effect.succeed({ bytes: jieba, upstreamVersion }),
      });
      yield* segmenter.resolve(VALID);
      expect(yield* segmenter.status).toEqual({
        kind: "ready",
        version: VALID.version,
      });

      upstreamVersion = "2.3.0";
      const fallback = yield* segmenter.resolve(VALID, { reread: true });
      expect(yield* segmenter.status).toEqual({
        kind: "pack-outdated",
      });
      expect(fallback).toBeDefined();
      expect(fallback?.words(TITLE)).not.toContain("华人");
    }),
);

it("a pack without a recorded version counts as the jieba-wasm version of the first Resource Pack", () => {
  expect(jiebaVersionRefusal(undefined, LEGACY_PACK_JIEBA_VERSION)).toBe(
    undefined,
  );
  expect(jiebaVersionRefusal(undefined, "2.5.0")).toEqual({
    kind: "pack-outdated",
  });
});
