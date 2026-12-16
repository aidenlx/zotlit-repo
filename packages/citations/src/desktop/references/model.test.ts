import type { ReferencesHost } from "#__fixtures__/references.ts";
import type {
  DocumentCitationSet,
  ReferenceSource,
} from "#obsidian/citation-index/service.ts";
import type {
  BibliographyRenderOutcome,
  BibliographyRenderResult,
} from "#obsidian/pandoc/render-cache.ts";
import { it } from "@effect/vitest";
import { Cause, Effect, Option } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, vi } from "vitest";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { FIELD_CITATION_STYLE } from "@zotlit/plugin-kernel/constants.ts";
import { activeNoteAtom } from "@zotlit/plugin-services/obsidian/note-index/atoms.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import { advanceOccurrence, shiftedOccurrence } from "./model.ts";

import { changeSignal } from "#__fixtures__/change-signal.ts";
import { makeReferencesHost } from "#__fixtures__/references.ts";
import { citationLookupStateAtom } from "#obsidian/citation-index/atoms.ts";
import { bibliographyRevisionsAtom } from "#obsidian/pandoc/atoms.ts";
import {
  engineHintDismissedAtom,
  metadataRevisionAtom,
  openIndexedKeyCommand,
  openReferenceLinkCommand,
  referencesSelectionAtom,
  revealReferenceOccurrenceCommand,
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
const renderValue: BibliographyRenderResult = {
  entries: [
    { id: "ref-book", marker: undefined, content: [{ t: "Str", c: "Book" }] },
  ],
  hasEntryMarkers: false,
};
const outcome: BibliographyRenderOutcome = {
  kind: "held",
  key: "book-render",
  record: {
    status: "fresh",
    value: renderValue,
    settled: Promise.resolve(renderValue),
  },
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
const succeeded = (
  host: ReferencesHost,
  command: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>,
) =>
  Effect.promise(() =>
    settled(
      host,
      command,
      (result) => AsyncResult.isSuccess(result) && !result.waiting,
    ),
  );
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
  result: BibliographyRenderOutcome = outcome,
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

it.effect("interrupts a document read when its leaf closes", () =>
  Effect.gen(function* () {
    const host = yield* hostEffect();
    host.follow("draft.md");
    const session = host.openSession();
    yield* until(host.changed, () =>
      expect(host.scans.length).toBeGreaterThan(0),
    );
    session[Symbol.dispose]();
    yield* until(host.changed, () =>
      expect(host.cancelled).toContain("draft.md"),
    );
    host.scans.at(-1)!.resolve(set);
    expect(host.renders).toHaveLength(0);
  }),
);

it.effect("interrupts a render when its leaf closes", () =>
  Effect.gen(function* () {
    const host = yield* hostEffect();
    host.follow("draft.md");
    const session = host.openSession();
    yield* Effect.promise(() => finishScan(host, session));
    yield* until(host.changed, () => expect(host.renders).toHaveLength(1));
    session[Symbol.dispose]();
    yield* until(host.changed, () =>
      expect(host.cancelledRenders).toContain(1),
    );
  }),
);

it.effect("interrupts the old note's scan when the active note changes", () =>
  Effect.gen(function* () {
    const host = yield* hostEffect();
    host.follow("first.md");
    const session = yield* open(host);
    yield* until(host.changed, () =>
      expect(host.scans.at(-1)?.file.path).toBe("first.md"),
    );
    host.follow("second.md");
    yield* until(host.changed, () => {
      expect(host.scans.at(-1)?.file.path).toBe("second.md");
      expect(host.cancelled).toContain("first.md");
    });
    host.scans[0]!.resolve({ ...set, citations: [] });
    yield* ready(host, session);
    expect(session.state().copy).toMatchObject({
      kind: "ready",
      target: { path: "second.md" },
    });
  }),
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
  "shows the empty state when it knows the note cites nothing, before the render ends",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      yield* until(host.changed, () => expect(host.scans).toHaveLength(1));
      host.scans[0]!.resolve({ ...set, citations: [] });
      yield* until(host.changed, () => expect(host.renders).toHaveLength(1));
      expect(session.state().content).toBe("empty");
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
  "shows the message, not the last note's list, when the next note cannot be read, and scans again on an edit of that note",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("first.md");
      const session = yield* open(host);
      yield* ready(host, session);
      expect(session.state().content).toBe("list");
      const second = host.follow("second.md")!;
      yield* until(host.changed, () =>
        expect(host.scans.at(-1)?.file.path).toBe("second.md"),
      );
      host.scans.at(-1)!.reject(new Error("The disk is not readable"));
      yield* scanFailed(host, session);
      expect(session.state().content).toBe("scan-failed");
      expect(session.state().copy).toEqual({
        kind: "blocked",
        reason: "scan-failed",
      });

      const scans = host.scans.length;
      const revision = host.registry.get(metadataRevisionAtom);
      host.metadataCache.change(host.vault.add("other.md"), {});
      yield* Effect.promise(() =>
        settled(host, metadataRevisionAtom, (current) => current > revision),
      );
      expect(host.scans).toHaveLength(scans);
      host.metadataCache.change(second, {});
      yield* until(host.changed, () =>
        expect(host.scans).toHaveLength(scans + 1),
      );
      yield* Effect.promise(() => finishScan(host, session));
      yield* until(host.changed, () => expect(host.renders).toHaveLength(2));
      yield* Effect.promise(() => finishRender(host, session));
      expect(session.state().content).toBe("list");
      expect(session.state().copy).toMatchObject({
        kind: "ready",
        target: { path: "second.md" },
      });
    }),
);

it.effect(
  "keeps the rendered list and copy target when a rescan finds equal citations",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      yield* ready(host, session);
      const copy = session.state().copy;
      const scan = host.scans.at(-1);
      host.index.emit({ type: "membership-changed" });
      yield* until(host.changed, () =>
        expect(host.scans.at(-1)).not.toBe(scan),
      );
      yield* Effect.promise(() => finishScan(host, session));
      expect(host.renders).toHaveLength(1);
      expect(session.state().copy).toEqual(copy);
    }),
);

it.effect(
  "follows a shift of the followed note without a read or a render",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      yield* ready(host, session);
      const state = session.state();
      const runs = [{ from: 0, delta: 3, line: 1, column: 0 }];
      host.index.emit({
        type: "changed",
        path: "draft.md",
        shifts: { from: "before", to: "after", runs },
      });
      yield* Effect.promise(() =>
        settled(host, session.model.shifts, (shifts) => shifts.length === 1),
      );
      const revision = host.registry.get(metadataRevisionAtom);
      host.metadataCache.change(host.vault.add("other.md"), {});
      yield* Effect.promise(() =>
        settled(host, metadataRevisionAtom, (current) => current > revision),
      );
      expect(host.scans).toHaveLength(1);
      expect(host.renders).toHaveLength(1);
      expect(session.state()).toBe(state);
      expect(
        shiftedOccurrence(host.registry.get(session.model.shifts), {
          kind: "citekey",
          raw: "rivers2020",
          position: {
            start: { line: 2, col: 4, offset: 10 },
            end: { line: 2, col: 15, offset: 21 },
          },
        }).position,
      ).toEqual({
        start: { line: 3, col: 4, offset: 13 },
        end: { line: 3, col: 15, offset: 24 },
      });
    }),
);

it.effect("reads once when the followed note's citation style changes", () =>
  Effect.gen(function* () {
    const host = yield* hostEffect();
    const file = host.follow("draft.md")!;
    const session = yield* open(host);
    yield* ready(host, session);

    host.metadataCache.change(file, {
      frontmatter: { [FIELD_CITATION_STYLE]: "new-style" },
    });
    yield* until(host.changed, () => expect(host.scans).toHaveLength(2));
    host.scans.at(-1)!.resolve(set);
    yield* until(host.changed, () => expect(host.renders).toHaveLength(2));
    yield* Effect.promise(() => finishRender(host, session));
    yield* Effect.yieldNow;

    expect(host.scans).toHaveLength(2);
  }),
);

it.effect(
  "reads nothing on a Zotero change or a lookup revalidation that keeps its revision",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const session = yield* open(host);
      yield* ready(host, session);

      host.changeZotero();
      yield* until(host.changed, () => expect(host.renders).toHaveLength(2));
      for (const status of ["revalidating", "fresh"] as const) {
        host.setLookup(status);
        yield* Effect.promise(() =>
          settled(
            host,
            citationLookupStateAtom,
            (lookup) => lookup.status === status,
          ),
        );
      }
      yield* Effect.promise(() => finishRender(host, session));

      expect(host.scans).toHaveLength(1);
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

it.effect("keeps the last render's failure banner while its retry runs", () =>
  Effect.gen(function* () {
    const host = yield* hostEffect();
    host.follow("draft.md");
    const session = yield* open(host);
    yield* Effect.promise(() => finishScan(host, session));
    yield* Effect.promise(() =>
      finishRender(host, session, {
        ...outcome,
        record: { ...outcome.record, status: "failed" },
      }),
    );
    expect(session.state().formattingFailed).toBe(true);
    host.invalidate();
    yield* until(host.changed, () => expect(host.renders).toHaveLength(2));
    expect(session.state().formattingFailed).toBe(true);
    expect(session.state().copy).toEqual({
      kind: "blocked",
      reason: "pending",
    });
    yield* Effect.promise(() => finishRender(host, session));
    expect(session.state().formattingFailed).toBe(false);
  }),
);

it.effect("reloads only for its held render key", () =>
  Effect.gen(function* () {
    const host = yield* hostEffect();
    host.follow("draft.md");
    const session = yield* open(host);
    yield* ready(host, session);
    host.bibliography.emit({ _tag: "changed", key: "other-render" });
    yield* Effect.promise(() =>
      settled(
        host,
        bibliographyRevisionsAtom,
        (revisions) => revisions["other-render"] === 1,
      ),
    );
    expect(host.renders).toHaveLength(1);
    host.bibliography.emit({ _tag: "changed", key: "book-render" });
    yield* until(host.changed, () => expect(host.renders).toHaveLength(2));
    yield* Effect.promise(() => finishRender(host, session));
    host.bibliography.emit({ _tag: "settled", key: "book-render", held: null });
    yield* until(host.changed, () => expect(host.renders).toHaveLength(3));
    yield* Effect.promise(() => finishRender(host, session));
  }),
);

it.effect("updates entry serials from the followed note's citation text", () =>
  Effect.gen(function* () {
    const host = yield* hostEffect();
    host.follow("draft.md");
    const session = yield* open(host);
    yield* ready(host, session);
    yield* host.text.awaitSubscribers((count) => count > 0);
    host.setCitationText("draft.md", {
      lookup: set.lookup,
      entrySerials: true,
      formatted: new Map(),
      summaries: new Map(),
      literalWorks: new Map(),
    });
    yield* Effect.promise(() =>
      settled(
        host,
        session.model.state,
        (state) =>
          state.listMode.kind === "bibliography" && state.listMode.entrySerials,
      ),
    );
    expect(session.state().listMode).toEqual({
      kind: "bibliography",
      hasEntryMarkers: false,
      entrySerials: true,
    });
    expect(host.renders).toHaveLength(1);
  }),
);

it.effect(
  "closing one leaf interrupts its read and leaves the other leaf reading",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const first = host.openSession();
      const second = yield* open(host);
      yield* until(host.changed, () => expect(host.scans).toHaveLength(2));
      expect(host.index.subscribers).toBe(2);
      expect(host.bibliography.subscribers).toBe(1);
      first[Symbol.dispose]();
      yield* until(host.changed, () => expect(host.cancelled).toHaveLength(1));
      yield* ready(host, second);
      expect(second.state().copy.kind).toBe("ready");
    }),
);

it.effect(
  "keeps the closed hint closed for a pane opened after its pane closed",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      host.follow("draft.md");
      const first = host.openSession();
      expect(first.state().engineHintDismissed).toBe(false);
      host.registry.set(engineHintDismissedAtom, true);
      first[Symbol.dispose]();

      const later = yield* open(host);

      expect(later.state().engineHintDismissed).toBe(true);
    }),
);

it.effect("runs service gestures while their commands are held", () =>
  Effect.gen(function* () {
    const opened: string[] = [];
    const host = yield* Effect.acquireRelease(
      Effect.promise(() =>
        makeReferencesHost({
          openIndexedKey: (key) =>
            Effect.sync(() => {
              opened.push(key);
            }),
        }),
      ),
      (host) => Effect.promise(() => host.close()),
    );
    for (const command of [
      openIndexedKeyCommand,
      openReferenceLinkCommand,
      revealReferenceOccurrenceCommand,
    ]) {
      yield* Effect.acquireRelease(
        Effect.sync(() => host.registry.mount(command)),
        (release) => Effect.sync(() => release()),
      );
    }
    host.registry.set(openIndexedKeyCommand, "BOOK0001");
    yield* succeeded(host, openIndexedKeyCommand);
    expect(opened).toEqual(["BOOK0001"]);
    host.registry.set(openReferenceLinkCommand, {
      linkpath: "notes/BOOK0001",
      sourcePath: "draft.md",
    });
    yield* succeeded(host, openReferenceLinkCommand);
    expect(host.workspace.opened).toMatchObject([
      { linktext: "notes/BOOK0001", sourcePath: "draft.md", newLeaf: false },
    ]);
    const view = host.workspace.openMarkdownEditor("draft.md");
    const flash = vi.fn<typeof view.setEphemeralState>();
    view.setEphemeralState = flash;
    const occurrence = {
      kind: "citekey" as const,
      raw: "rivers2020",
      position: {
        start: { line: 0, col: 0, offset: 0 },
        end: { line: 0, col: 11, offset: 11 },
      },
    };
    host.registry.set(revealReferenceOccurrenceCommand, {
      sourcePath: "draft.md",
      occurrence,
    });
    yield* succeeded(host, revealReferenceOccurrenceCommand);
    expect(host.workspace.activated).toContain(view.leaf);
    expect(flash).toHaveBeenCalledWith({
      startLoc: occurrence.position.start,
      endLoc: occurrence.position.end,
      line: 0,
    });
  }),
);

it.effect(
  "keeps an occurrence cursor per leaf and wraps at the last occurrence",
  () =>
    Effect.gen(function* () {
      const host = yield* hostEffect();
      const first = yield* open(host);
      const second = yield* open(host);
      const { registry } = host;
      registry.update(first.model.cursors, advanceOccurrence("BOOK0001", 2));
      registry.update(first.model.cursors, advanceOccurrence("BOOK0001", 2));
      expect(registry.get(first.model.cursors)["BOOK0001"]).toBe(1);
      expect(registry.get(second.model.cursors)).toEqual({});
      registry.update(first.model.cursors, advanceOccurrence("BOOK0001", 2));
      expect(registry.get(first.model.cursors)["BOOK0001"]).toBe(0);
      const unchanged = registry.get(first.model.cursors);
      expect(advanceOccurrence("BOOK0001", 0)(unchanged)).toBe(unchanged);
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
