import type { ReferencesHost } from "#__fixtures__/references.ts";
import type {
  DocumentCitationSet,
  ReferenceSource,
} from "#obsidian/citation-index/service.ts";
import type { DocumentCitations } from "#obsidian/citation-text/service.ts";
import { it } from "@effect/vitest";
import { Cause, Effect, Option } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect } from "vitest";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import { activeNoteAtom } from "@zotlit/plugin-services/obsidian/note-index/atoms.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import { changeSignal } from "#__fixtures__/change-signal.ts";
import { makeReferencesHost } from "#__fixtures__/references.ts";
import {
  openIndexedKeyCommand,
  referencesSelectionAtom,
} from "#obsidian/references/atoms.ts";

type Session = ReturnType<ReferencesHost["openSession"]>;
const source: ReferenceSource = {
  csl: { id: "ref-book", type: "book", title: "Book" },
  summary: "Rivers (2020): Book",
  citationSummary: "Rivers (2020)",
  itemKey: "BOOK0001",
  itemID: 1,
  groupID: null,
  citekey: "rivers2020",
  linkpath: "notes/BOOK0001",
  attachments: [],
};
const set: DocumentCitationSet = {
  sources: new Map([["BOOK0001", source]]),
  presentKeys: new Set(["BOOK0001"]),
  database: "ready",
  syntaxes: {
    citekey: "included",
    wikilink: "excluded",
    annotation: "included",
  },
  omittedSyntaxes: [],
  coverage: "complete",
  lookup: lookupAnswer(),
  occurrences: [],
  errors: [],
  citations: [
    {
      indexedKey: "BOOK0001",
      linkpath: source.linkpath,
      refNumber: 1,
      occurrences: [],
      outcome: { kind: "resolved", source },
    },
  ],
};
const renderValue: DocumentCitations = {
  lookup: set.lookup,
  entrySerials: false,
  formatted: new Map(),
  summaries: new Map(),
  literalWorks: new Map(),
  bibliography: {
    entries: [
      { id: "BOOK0001", marker: undefined, content: [{ t: "Str", c: "Book" }] },
    ],
    hasEntryMarkers: false,
  },
};
const outcome: Held<DocumentCitations> = {
  status: "fresh",
  value: renderValue,
  settled: Promise.resolve(renderValue),
};
const hostEffect = () =>
  Effect.acquireRelease(
    Effect.promise(() => makeReferencesHost()),
    (host) => Effect.promise(() => host.close()),
  );
const open = (host: ReferencesHost) =>
  Effect.acquireDisposable(Effect.sync(() => host.openSession()));
const until = (
  signal: ReturnType<typeof changeSignal>,
  assertion: () => void,
) => Effect.promise(() => signal.untilPasses(assertion));
function settled<A>(
  host: ReferencesHost,
  atom: Atom.Atom<A>,
  holds: (value: A) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (holds(host.registry.get(atom))) return resolve();
    const off = host.registry.subscribe(atom, (value) => {
      if (!holds(value)) return;
      off();
      resolve();
    });
  });
}
async function finishScan(host: ReferencesHost, session: Session) {
  await host.changed.until(() => host.scans.length > 0);
  host.scans.at(-1)!.resolve(set);
  await settled(host, session.model.scanned, (result) =>
    Option.exists(AsyncResult.value(result), (value) => value?.set === set),
  );
}
async function finishRender(
  host: ReferencesHost,
  session: Session,
  result: Held<DocumentCitations> = outcome,
) {
  await host.changed.until(() => host.renders.length > 0);
  host.renders.at(-1)!.resolve(result);
  await settled(host, session.model.loaded, (loaded) => !loaded.waiting);
}
const ready = (host: ReferencesHost, session: Session) =>
  Effect.promise(async () => {
    await finishScan(host, session);
    await finishRender(host, session);
  });
const scanFailed = (host: ReferencesHost, session: Session) =>
  Effect.promise(() =>
    settled(
      host,
      session.model.scanned,
      (result) => AsyncResult.isFailure(result) && !result.waiting,
    ),
  );

it.effect(
  "shows the loading state, not the empty state, until it knows and formats the cited works",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      expect(session.state().content).toBe("loading");
      expect(session.state().copy).toEqual({
        kind: "blocked",
        reason: "pending",
      });
      yield* Effect.promise(() => finishScan(host, session));
      yield* until(host.changed, () => expect(host.renders).toHaveLength(1));
      expect(session.state().entries.map((entry) => entry.kind)).toEqual([
        "summary",
      ]);
      expect(session.state().content).toBe("loading");
      yield* Effect.promise(() => finishRender(host, session));
      expect(session.state().content).toBe("list");
    }),
);

it.effect(
  "shows the loading state, not the empty state of the last note, when the active note changes",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("first.md");
      const session = yield* open(host);
      yield* until(host.changed, () => expect(host.scans).toHaveLength(1));
      host.scans[0]!.resolve({ ...set, citations: [] });
      yield* Effect.promise(() =>
        settled(
          host,
          session.model.state,
          (state) => state.content === "empty",
        ),
      );
      host.follow("second.md");
      yield* until(host.changed, () =>
        expect(host.scans.at(-1)?.file.path).toBe("second.md"),
      );
      expect(session.state().content).toBe("loading");
    }),
);

it.effect(
  "shows the no-note message, not the empty state, when no note is open",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow(null);
      const session = yield* open(host);
      yield* Effect.promise(() =>
        settled(
          host,
          session.model.state,
          (state) => state.content !== "loading",
        ),
      );
      expect(session.state().content).toBe("no-note");
    }),
);

it.effect(
  "shows the database message, not the empty state, when the Zotero database is unavailable",
  () =>
    Effect.gen(function* () {
      const host = yield* Effect.acquireRelease(
        Effect.promise(() =>
          makeReferencesHost({
            zoteroState: {
              state: "degraded",
              error: null,
              moved: false,
              dbFileMissing: false,
              activeReadMode: null,
            },
          }),
        ),
        (host) => Effect.promise(() => host.close()),
      );
      host.follow("draft.md");
      const session = yield* open(host);
      yield* until(host.changed, () => expect(host.scans).toHaveLength(1));
      host.scans[0]!.resolve({ ...set, citations: [], database: "unreadable" });
      yield* Effect.promise(() =>
        settled(
          host,
          session.model.state,
          (state) => state.content !== "loading",
        ),
      );
      expect(session.state().content).toBe("db-unavailable");
    }),
);

it.effect(
  "shows the database message, not the message of the note, when the scan fails while the Zotero database is unavailable",
  () =>
    Effect.gen(function* () {
      const host = yield* Effect.acquireRelease(
        Effect.promise(() =>
          makeReferencesHost({
            zoteroState: {
              state: "degraded",
              error: null,
              moved: false,
              dbFileMissing: false,
              activeReadMode: null,
            },
          }),
        ),
        (host) => Effect.promise(() => host.close()),
      );
      host.follow("draft.md");
      const session = yield* open(host);
      yield* until(host.changed, () => expect(host.scans).toHaveLength(1));
      host.scans[0]!.reject(new Error("The disk is not readable"));
      yield* scanFailed(host, session);
      expect(session.state().content).toBe("db-unavailable");
      expect(session.state().copy).toEqual({
        kind: "blocked",
        reason: "scan-failed",
      });
    }),
);

it.effect(
  "reads the active note from the workspace while Obsidian defers its file-open event",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      const workspaceReads: (string | null)[] = [];
      const getActiveFile = host.workspace.getActiveFile.bind(host.workspace);
      host.workspace.getActiveFile = () => {
        const active = getActiveFile();
        workspaceReads.push(active?.path ?? null);
        host.changed.notify();
        return active;
      };
      host.registry.mount(activeNoteAtom);
      yield* until(host.changed, () => expect(workspaceReads).toContain(null));
      const file = host.vault.add("draft.md");
      file.extension = "md";
      host.workspace.activeFile = file;
      const session = yield* open(host);
      yield* Effect.promise(() =>
        settled(host, referencesSelectionAtom, (selection) => selection.ready),
      );
      expect(host.registry.get(activeNoteAtom).path).toBeNull();
      expect(host.registry.get(referencesSelectionAtom).path).toBe("draft.md");
      yield* until(host.changed, () =>
        expect(host.scans.at(-1)?.file.path).toBe("draft.md"),
      );
      expect(session.state().content).toBe("loading");
    }),
);

it.effect(
  "says that it cannot read the citations of the note, logs the cause once, and scans again on Try again",
  () =>
    Effect.gen(function* () {
      const logs = yield* Effect.acquireRelease(
        Effect.sync(() => captureLogRecords("warning")),
        (logs) => Effect.sync(logs.release),
      );
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      yield* until(host.changed, () => expect(host.scans).toHaveLength(1));
      const cause = new Error("The disk is not readable");
      host.scans[0]!.reject(cause);
      yield* scanFailed(host, session);
      expect(session.state().content).toBe("scan-failed");
      expect(session.state().copy).toEqual({
        kind: "blocked",
        reason: "scan-failed",
      });
      expect(
        logs.records.map((record) => Cause.squash(record.cause)),
      ).toMatchObject([{ _tag: "VaultError", path: "draft.md", cause }]);

      host.registry.refresh(session.model.scanned);
      yield* until(host.changed, () => expect(host.scans).toHaveLength(2));
      expect(session.state().content).toBe("loading");
      yield* ready(host, session);
      expect(session.state().content).toBe("list");
      expect(logs.records).toHaveLength(1);
    }),
);

it.effect(
  "reads again on a new lookup revision and on a lookup that recovers",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      yield* ready(host, session);

      host.setLookup("fresh", "2");
      yield* until(host.changed, () => expect(host.scans).toHaveLength(2));
      host.setLookup("failed");
      host.setLookup("fresh");
      yield* until(host.changed, () => expect(host.scans).toHaveLength(4));
    }),
);

it.effect(
  "hides the old bibliography while the note’s new style or language is loading",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      const file = host.follow("draft.md")!;
      const session = yield* open(host);
      yield* ready(host, session);

      const style = { "zotlit-csl": "http://www.zotero.org/styles/apa" };
      for (const frontmatter of [style, { ...style, lang: "de-DE" }]) {
        const scans = host.scans.length;
        const renders = host.renders.length;
        host.metadataCache.change(file, { frontmatter });
        yield* until(host.changed, () =>
          expect(host.scans).toHaveLength(scans + 1),
        );
        host.scans.at(-1)!.resolve(set);
        yield* until(host.changed, () =>
          expect(host.renders).toHaveLength(renders + 1),
        );
        expect(session.state().content).toBe("loading");
        expect(session.state().copy).toEqual({
          kind: "blocked",
          reason: "pending",
        });
        yield* Effect.promise(() => finishRender(host, session));
        expect(session.state().content).toBe("list");
      }
    }),
);

it.effect(
  "reloads on a Zotero change and keeps formatted entries while the read runs",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      yield* ready(host, session);
      host.changeZotero();
      yield* until(host.changed, () => expect(host.renders).toHaveLength(2));
      expect(session.state().entries[0]?.kind).toBe("rendered");
      expect(session.state().content).toBe("list");
      expect(session.state().copy).toEqual({
        kind: "blocked",
        reason: "pending",
      });
      yield* Effect.promise(() => finishRender(host, session));
      expect(session.state().copy.kind).toBe("ready");
    }),
);

it.effect(
  "reloads the followed note’s serials on change and keeps entries after a failed refresh",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      yield* ready(host, session);
      yield* host.text.awaitSubscribers((count) => count > 0);
      host.text.emit({ type: "changed", path: "draft.md" });
      yield* until(host.changed, () => expect(host.renders).toHaveLength(2));
      const value = { ...renderValue, entrySerials: true };
      yield* Effect.promise(() =>
        finishRender(host, session, {
          status: "fresh",
          value,
          settled: Promise.resolve(value),
        }),
      );
      expect(session.state().listMode).toEqual({
        kind: "bibliography",
        hasEntryMarkers: false,
        entrySerials: true,
      });
      host.text.emit({ type: "settled", path: "draft.md", held: outcome });
      yield* until(host.changed, () => expect(host.renders).toHaveLength(3));
      yield* Effect.promise(() =>
        finishRender(host, session, { ...outcome, status: "failed" }),
      );
      expect(session.state().formattingFailed).toBe(true);
      expect(session.state().entries[0]?.kind).toBe("rendered");
      expect(session.state().copy).toEqual({
        kind: "blocked",
        reason: "failed",
      });
    }),
);

it.effect(
  "opens notes from two References panes without cancelling either creation",
  () =>
    Effect.gen(function* () {
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const started: string[] = [];
      const opened: string[] = [];
      const cancelled: string[] = [];
      const progress = changeSignal();
      const host = yield* Effect.acquireRelease(
        Effect.promise(() =>
          makeReferencesHost({
            openIndexedKey: (key) =>
              Effect.gen(function* () {
                yield* Effect.promise((signal) => {
                  started.push(key);
                  progress.notify();
                  signal.addEventListener("abort", () => {
                    cancelled.push(key);
                    progress.notify();
                  });
                  return key === "BOOK0001" ? first.promise : second.promise;
                });
                opened.push(key);
                progress.notify();
              }),
          }),
        ),
        (host) => Effect.promise(() => host.close()),
      );
      const releases = [
        host.registry.mount(openIndexedKeyCommand),
        host.registry.mount(openIndexedKeyCommand),
      ];
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const release of releases) release();
        }),
      );
      host.registry.set(openIndexedKeyCommand, "BOOK0001");
      yield* until(progress, () => expect(started).toEqual(["BOOK0001"]));
      host.registry.set(openIndexedKeyCommand, "BOOK0002");
      yield* until(progress, () =>
        expect(started).toEqual(["BOOK0001", "BOOK0002"]),
      );
      expect(cancelled).toEqual([]);
      second.resolve();
      yield* until(progress, () => expect(opened).toEqual(["BOOK0002"]));
      first.resolve();
      yield* until(progress, () =>
        expect(opened).toEqual(["BOOK0002", "BOOK0001"]),
      );
    }),
);

it.effect(
  "keeps note creation after the last References pane closes until plugin unload",
  () =>
    Effect.gen(function* () {
      const created = Promise.withResolvers<void>();
      const expired = Promise.withResolvers<void>();
      const started: string[] = [];
      const opened: string[] = [];
      const cancelled: string[] = [];
      const progress = changeSignal();
      const host = yield* Effect.acquireRelease(
        Effect.promise(() =>
          makeReferencesHost({
            openIndexedKey: (key) =>
              Effect.gen(function* () {
                yield* Effect.promise((signal) => {
                  started.push(key);
                  progress.notify();
                  signal.addEventListener("abort", () => {
                    cancelled.push(key);
                    progress.notify();
                  });
                  return key === "BOOK0001"
                    ? created.promise
                    : new Promise<never>(() => {});
                });
                opened.push(key);
                progress.notify();
              }),
          }),
        ),
        (host) => Effect.promise(() => host.close()),
      );
      const release = host.registry.mount(openIndexedKeyCommand);
      host.registry.set(openIndexedKeyCommand, "BOOK0001");
      yield* until(progress, () => expect(started).toEqual(["BOOK0001"]));
      release();
      const sentinel = Atom.make(null);
      host.registry.onNodeRemoved = (node) => {
        if (node.atom === sentinel) expired.resolve();
      };
      host.registry.get(sentinel);
      yield* Effect.promise(() => expired.promise);
      expect(cancelled).toEqual([]);
      created.resolve();
      yield* until(progress, () => expect(opened).toEqual(["BOOK0001"]));
      host.registry.set(openIndexedKeyCommand, "BOOK0002");
      yield* until(progress, () =>
        expect(started).toEqual(["BOOK0001", "BOOK0002"]),
      );
      host.registry.dispose();
      yield* until(progress, () => expect(cancelled).toEqual(["BOOK0002"]));
      expect(opened).toEqual(["BOOK0001"]);
    }),
);
