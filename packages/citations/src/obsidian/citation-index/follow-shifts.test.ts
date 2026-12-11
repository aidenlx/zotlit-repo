import type { CitationIndexHarness } from "#__fixtures__/citation-index/test-harness.ts";
import type { CitationParseClient } from "#core/citation-parse/client.ts";
import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";

import {
  FIELD_CITEKEY,
  FIELD_ZOTERO_KEY,
} from "@zotlit/plugin-kernel/constants.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { CitedBySnapshot, FollowedDocument } from "./service.ts";

import { reached, record, recorded } from "#__fixtures__/change-signal.ts";
import {
  createCitationIndexHarness,
  KEY_A,
  KEY_B,
} from "#__fixtures__/citation-index/test-harness.ts";
import { shiftedOccurrence } from "#desktop/references/model.ts";

const noteOf = (lines: number, citation = "@doe2024") =>
  Array.from({ length: lines }, (_, line) =>
    line === Math.floor(lines / 2)
      ? `Line ${line} cites ${citation} here.`
      : `Line ${line} has plain prose.`,
  ).join("\n");

async function following(lines: number) {
  const reads = { count: 0, staleShifts: false };
  const harness = await createCitationIndexHarness(
    { "draft.md": noteOf(lines), "other.md": "Plain prose." },
    {
      wrapClient: (client: CitationParseClient): CitationParseClient => ({
        ...client,
        records: (appId, paths) => {
          if (paths.includes("draft.md")) reads.count += 1;
          return client.records(appId, paths);
        },
        document: (appId, path) => {
          if (path === "draft.md") reads.count += 1;
          return client.document(appId, path);
        },
        index: (appId, request) =>
          Effect.map(client.index(appId, request), (answer) =>
            reads.staleShifts && answer.shifts
              ? { ...answer, shifts: { ...answer.shifts, from: "stale" } }
              : answer,
          ),
      }),
    },
  );
  harness.workspace.layoutReady();
  await harness.index.bridge.runPromise(harness.index.whenIndexed);
  const seen: FollowedDocument[] = [];
  const snapshots: CitedBySnapshot[] = [];
  const stop = harness.index.bridge.subscribe(
    harness.index
      .followDocument(harness.draft)
      .pipe(
        Stream.catch((error) =>
          Stream.fromEffect(cannotFail("The followed note reads", error)),
        ),
      ),
    record(seen),
  );
  const stopCitedBy = harness.index.bridge.runSync(
    harness.index.observeCitedBy(KEY_A, record(snapshots)),
  );
  await expect.poll(() => seen.length).toBe(1);
  await expect.poll(() => snapshots.at(-1)?.groups.length).toBe(1);
  await settle(harness);
  snapshots.length = 0;
  return {
    harness,
    reads,
    seen,
    snapshots,
    async type(text: string) {
      harness.metadataCache.change(harness.draft, text);
      await settle(harness);
    },
    async shifted() {
      await this.type(`Typed words.\n${noteOf(lines)}`);
      await recorded(seen, () => expect(seen.at(-1)!.shifts).toHaveLength(1));
    },
    async [Symbol.asyncDispose]() {
      stop();
      stopCitedBy();
      await harness[Symbol.asyncDispose]();
    },
  };
}

const settle = async (harness: CitationIndexHarness) => {
  await harness.index.bridge.runPromise(harness.index.waitUntilSettled(1000));
};

const firstOccurrence = (document: FollowedDocument) =>
  document.set.citations[0]!.occurrences[0]!;

describe.each([200, 20_000])(
  "References and Cited By of a %i-line note",
  (lines) => {
    it("shift held occurrences on plain typing and read nothing", async () => {
      await using follow = await following(lines);
      const before = follow.seen[0]!;
      follow.reads.count = 0;

      await follow.type(`Typed words.\n${noteOf(lines)}`);
      await reached(follow.seen, 2);
      await reached(follow.snapshots, 1);

      expect(follow.reads.count).toBe(0);
      const fresh = await follow.harness.index.bridge.runPromise(
        follow.harness.index.getDocumentCitationSet(follow.harness.draft),
      );
      const freshCitedBy = await follow.harness.index.bridge.runPromise(
        follow.harness.index.getCitedBy(KEY_A),
      );
      expect(follow.snapshots).toHaveLength(1);
      expect(follow.snapshots.at(-1)!.groups).toEqual(freshCitedBy.groups);
      const latest = follow.seen.at(-1)!;
      expect(latest.set).toBe(before.set);
      expect(latest.shifts).toHaveLength(1);
      expect(
        shiftedOccurrence(latest.shifts, firstOccurrence(before)).position,
      ).toEqual(fresh.citations[0]!.occurrences[0]!.position);
    }, 60_000);

    it("each read once when a shift does not start from the held anchors", async () => {
      await using follow = await following(lines);
      follow.reads.count = 0;
      follow.reads.staleShifts = true;

      await follow.type(`Typed words.\n${noteOf(lines)}`);
      await reached(follow.seen, 2);
      await reached(follow.snapshots, 1);

      expect(follow.reads.count).toBe(2);
      expect(follow.seen.at(-1)!.shifts).toEqual([]);
      expect(follow.snapshots.at(-1)!.groups).toEqual(
        (
          await follow.harness.index.bridge.runPromise(
            follow.harness.index.getCitedBy(KEY_A),
          )
        ).groups,
      );
    }, 60_000);

    it("read once when a citation changes", async () => {
      await using follow = await following(lines);
      follow.reads.count = 0;

      await follow.type(noteOf(lines, "@roe2025"));
      await reached(follow.seen, 2);
      await reached(follow.snapshots, 1);

      expect(follow.reads.count).toBe(1);
      expect(follow.snapshots.at(-1)!.groups).toEqual([]);
      expect(follow.seen.at(-1)!.set.citations[0]!.indexedKey).toBe(KEY_B);
    }, 60_000);

    it("each read once when the Literature Note of a cited item changes its key", async () => {
      await using follow = await following(lines);
      follow.reads.count = 0;

      follow.harness.metadataCache.setFrontmatter(
        follow.harness.metadataCache.files.get("Doe 2024.md")!,
        { [FIELD_ZOTERO_KEY]: "MOVED234", [FIELD_CITEKEY]: "doe2024" },
      );
      await settle(follow.harness);
      await follow.shifted();

      expect(follow.reads.count).toBe(2);
    }, 60_000);

    it("drops a deleted citing note from Cited By", async () => {
      await using follow = await following(lines);

      follow.harness.vault.deleteFile(follow.harness.draft);

      await expect.poll(() => follow.snapshots.at(-1)?.groups).toEqual([]);
    }, 60_000);

    it("read nothing when Zotero changes only items that the note does not cite", async () => {
      await using follow = await following(lines);
      follow.reads.count = 0;

      follow.harness.db.notifyChanged(["OTHER234"]);
      await follow.shifted();

      expect(follow.reads.count).toBe(0);
      expect(follow.seen).toHaveLength(2);
    }, 60_000);

    it("read once when Zotero changes a cited item or names no items", async () => {
      await using follow = await following(lines);
      follow.reads.count = 0;

      follow.harness.db.notifyChanged(["OTHER234", KEY_A]);
      await expect.poll(() => follow.reads.count).toBe(1);
      follow.harness.db.notifyChanged();
      await expect.poll(() => follow.reads.count).toBe(2);
      await follow.shifted();

      expect(follow.reads.count).toBe(2);
    }, 60_000);

    it("read nothing when another note is typed in", async () => {
      await using follow = await following(lines);
      follow.reads.count = 0;
      const other = follow.harness.metadataCache.files.get("other.md")!;

      follow.harness.metadataCache.change(other, "Some words.");
      await settle(follow.harness);
      await follow.shifted();
      await reached(follow.snapshots, 1);

      expect(follow.reads.count).toBe(0);
      expect(follow.seen).toHaveLength(2);
      expect(follow.snapshots).toHaveLength(1);
    }, 60_000);
  },
);
