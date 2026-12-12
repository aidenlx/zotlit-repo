import { it } from "@effect/vitest";
import { Effect } from "effect";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { expect } from "vitest";

import { CITATION_FRAGMENT_FIXTURES } from "@zotlit/plugin-kernel/__fixtures__/citation-fragments.ts";

import type { CitekeyStore, StoredRecord } from "./store.ts";
import { SCANNER_REVISION } from "./store.ts";

import { makeInProcessClient } from "#core/citation-parse/in-process.ts";

interface ScannerEntry {
  scannerRevision: number;
  note: string;
  input: string;
  record: string;
}

const fixtures = new URL("../../__fixtures__/citation-index/", import.meta.url);
const corpus = new URL("scanner-revision-corpus/", fixtures);
const entriesFile = new URL("scanner-revisions.released.json", import.meta.url);

const notes: [note: string, texts: string[]][] = [
  ...readdirSync(corpus)
    .filter((name) => name.endsWith(".md"))
    .map((name): [string, string[]] => [
      name,
      [readFileSync(new URL(name, corpus), "utf8")],
    ]),
  [
    "scan-note-corpus.jsonl",
    readFileSync(new URL("scan-note-corpus.jsonl", fixtures), "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => (JSON.parse(line) as { text: string }).text),
  ],
  [
    "citation-fragments.ts",
    CITATION_FRAGMENT_FIXTURES.flatMap(({ fragment }) =>
      fragment === null ? [] : [`[[Doe#cite:${fragment}]]`],
    ),
  ],
];

const sha256 = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value, (_key, field: unknown) =>
        field !== null && typeof field === "object" && !Array.isArray(field)
          ? Object.fromEntries(
              Object.entries(field).toSorted(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0,
              ),
            )
          : field,
      ),
    )
    .digest("hex");

// The worker writes each record through its own handlers, so the hash covers
// every field that a store record keeps.
const storedRecords = (texts: readonly string[]) =>
  Effect.gen(function* () {
    const records = new Map<string, StoredRecord>();
    const store: CitekeyStore = {
      load: () => Promise.resolve([...records.values()]),
      get: (path) => Promise.resolve(records.get(path)),
      getMany: (paths) =>
        Promise.resolve(paths.flatMap((path) => records.get(path) ?? [])),
      put: (record) => {
        records.set(record.path, record);
        return Promise.resolve();
      },
      drop: (path) => {
        records.delete(path);
        return Promise.resolve();
      },
      clear: () => {
        records.clear();
        return Promise.resolve();
      },
      close() {},
    };
    const client = yield* makeInProcessClient(() => Promise.resolve(store));
    return yield* Effect.forEach(
      texts,
      (text, n) =>
        Effect.gen(function* () {
          const path = `${n}.md`;
          yield* client.Index({
            appId: "corpus",
            path,
            generation: 1,
            text,
            mtime: 0,
            size: text.length,
          });
          const {
            path: _path,
            mtime: _mtime,
            size: _size,
            scannerRevision: _revision,
            ...record
          } = records.get(path)!;
          return record;
        }),
      { concurrency: 1 },
    );
  }).pipe(Effect.scoped);

it.effect(
  "each corpus note has the record hash of SCANNER_REVISION in scanner-revisions.released.json",
  () =>
    Effect.gen(function* () {
      const entries = JSON.parse(
        readFileSync(entriesFile, "utf8"),
      ) as ScannerEntry[];
      const changed: ScannerEntry[] = [];
      const missing: ScannerEntry[] = [];
      for (const [note, texts] of notes) {
        const records = yield* storedRecords(texts);
        const head: ScannerEntry = {
          scannerRevision: SCANNER_REVISION,
          note,
          input: sha256(texts),
          record: sha256(records),
        };
        const known = entries.find(
          ({ scannerRevision, input }) =>
            scannerRevision === SCANNER_REVISION && input === head.input,
        );
        if (!known) missing.push(head);
        else if (known.record !== head.record) changed.push(head);
      }
      const store = "packages/citations/src/worker/citation-index/store.ts";
      expect(
        changed,
        `The Citation Index now writes other records at SCANNER_REVISION ${SCANNER_REVISION} for ${changed.map(({ note }) => note).join(", ")}. A record that a release wrote at revision ${SCANNER_REVISION} stays in use until its note changes. Set SCANNER_REVISION in ${store} to ${SCANNER_REVISION + 1}, and add these entries to scanner-revisions.released.json:\n${JSON.stringify(
          changed.map((entry) => ({
            ...entry,
            scannerRevision: SCANNER_REVISION + 1,
          })),
          null,
          2,
        )}\nIf no release has revision ${SCANNER_REVISION} yet, replace its entries for these notes. check-format-versions refuses a change to an entry that a release holds.`,
      ).toEqual([]);
      expect(
        missing,
        `Add these entries to scanner-revisions.released.json:\n${JSON.stringify(missing, null, 2)}`,
      ).toEqual([]);
    }),
  60_000,
);
