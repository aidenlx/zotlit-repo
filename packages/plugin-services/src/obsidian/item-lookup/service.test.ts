import type {
  LibrarySourceView,
  OnlineLibraryStatus,
} from "#obsidian/library-source/status.ts";
// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Option,
  Queue,
  Ref,
  References,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { isDeepStrictEqual } from "node:util";
import { describe, expect } from "vitest";

import { USER_LIBRARY_ID } from "@zotlit/db";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { overridingClient } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { AvailableLibrary } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type {
  ChangeEvent,
  SearchIndexState,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import {
  ReadTooLarge,
  SearchComponentMissing as SearchComponentMissingError,
  SearchIndexBuilding,
  SearchIndexIncomplete,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";
import type { HandlersOptions } from "@zotlit/zotero-reads/worker/handlers.ts";

import {
  DOWNLOADED_COPY,
  layerLibraryScopeOf,
  layerTestItemLookup,
  onlineStatus,
  scopeState,
} from "./__fixtures__.ts";
import { SearchComponent } from "./search-component.ts";
import type { SearchComponentMissing, SearchState } from "./search-state.ts";
import type { SearchHit } from "./service.ts";

type SearchFailure = Effect.Error<ReturnType<ZoteroReadsClient["SearchItems"]>>;
import { ItemLookup } from "./service.ts";

import { ReadRefusalNotice } from "#obsidian/library-source/read-feedback.ts";
import { LibrarySource } from "#obsidian/library-source/tag.ts";

const keys = (hits: readonly SearchHit[]) => hits.map((hit) => hit.item.key);

describe("ItemLookup", () => {
  it.effect(
    "holds the status of the online library as the state of search until the library has a downloaded copy",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const viewOf = (status: OnlineLibraryStatus): LibrarySourceView => ({
          selected: "web-api",
          status,
          actions: { syncNow: false, replace: null, remove: true },
          stop: null,
        });
        const view = yield* SubscriptionRef.make(
          viewOf(
            onlineStatus({
              syncing: true,
              syncId: 1,
              progress: { phase: "download", done: 68400, total: 99392 },
            }),
          ),
        );
        const layerZoteroReadsResult = layerZoteroReads(reads.client);
        const subscriptionRef = yield* SubscriptionRef.make(scopeState([]));
        const context = yield* Layer.build(
          layerTestItemLookup(
            layerZoteroReadsResult,
            layerLibraryScopeOf(subscriptionRef),
            {
              source: Layer.mock(LibrarySource, {
                active: "web-api",
                kinds: ["file", "web-api"],
                reads: stubService<ZoteroReadsClient>(
                  "LibrarySource.reads",
                  {},
                ),
                viewChanges: SubscriptionRef.changes(view),
              }),
            },
          ),
        );
        const lookup = Context.get(context, ItemLookup);

        const waiting = yield* lookup.stateChanges.pipe(
          Stream.filter((state) => state._tag === "AwaitingCopy"),
          Stream.runHead,
        );
        expect(Option.getOrThrow(waiting)).toEqual({
          _tag: "AwaitingCopy",
          text: m.item_search_library_downloading({
            done: "68400",
            total: "99392",
          }),
          syncing: true,
        });

        const ready = yield* lookup.stateChanges.pipe(
          Stream.filter((state) => state._tag === "Ready"),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* SubscriptionRef.set(view, viewOf(onlineStatus(DOWNLOADED_COPY)));
        const readyResult = yield* Fiber.join(ready);
        expect(Option.getOrThrow(readyResult)).toEqual({
          _tag: "Ready",
          updating: false,
        });
      }),
  );

  it.effect(
    "holds a missing search component as the state of search, reads it again at each search of a dialog, names the Resource Pack once, and leaves that state when the component arrives with no search",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const notifier = testNotifier();
        const missing =
          yield* SubscriptionRef.make<SearchComponentMissing | null>({
            component: "search-tokenizer",
            cause: { kind: "pack-absent" },
          });
        const layerZoteroReadsResult = layerZoteroReads(reads.client);
        const subscriptionRef = yield* SubscriptionRef.make(
          scopeState([library(USER_LIBRARY_ID)]),
        );
        const context = yield* Layer.build(
          layerTestItemLookup(
            layerZoteroReadsResult,
            layerLibraryScopeOf(subscriptionRef),
            {
              notifier: notifier.layer,
              component: Layer.succeed(
                SearchComponent,
                SearchComponent.of({
                  missing: SubscriptionRef.get(missing),
                  changes: SubscriptionRef.changes(missing),
                }),
              ),
            },
          ),
        );
        const lookup = Context.get(context, ItemLookup);

        const searchResult = yield* lookup.search("Alpha");
        expect(searchResult).toEqual([]);
        const searchResult2 = yield* lookup.search("Beta");
        expect(searchResult2).toEqual([]);
        expect(
          notifier.notices.map(({ messages }) => noticeText(messages[0]!)),
        ).toEqual([
          `${m.notice_resource_pack()}\n${m.settings_resource_pack_status_absent()}`,
        ]);
        const stateResult = yield* lookup.state;
        expect(stateResult).toEqual({
          _tag: "ComponentMissing",
          component: "search-tokenizer",
          cause: { kind: "pack-absent" },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const dialog = yield* lookup.openSession;
            const searchResult = yield* dialog.search("Alpha");
            expect(searchResult).toEqual([]);
            const left = yield* lookup.stateChanges.pipe(
              Stream.filter((state) => state._tag !== "ComponentMissing"),
              Stream.runHead,
              Effect.forkChild({ startImmediately: true }),
            );
            yield* SubscriptionRef.set(missing, null);
            const leftResult = yield* Fiber.join(left);
            expect(Option.getOrThrow(leftResult)).toEqual({
              _tag: "Ready",
              updating: false,
            });
            expect((yield* dialog.search("Alpha")).length).toBeGreaterThan(0);
          }),
        );
      }),
  );

  it.effect(
    "starts the index with no search of a dialog when the Worker takes the search component after the component arrives",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const index = yield* Ref.make<SearchIndexState>({
          _tag: "ComponentMissing",
          component: "search-tokenizer",
        });
        const indexEvents = yield* Queue.unbounded<ChangeEvent>();
        const announce = (state: SearchIndexState) =>
          Effect.andThen(
            Ref.set(index, state),
            Queue.offer(indexEvents, { _tag: "search-index", state }),
          );
        const client = Effect.map(reads.client, (inner): ZoteroReadsClient => {
          const searchItems = inner.SearchItems as (
            payload: SearchPayload,
            options?: object,
          ) => Effect.Effect<unknown, SearchFailure>;
          const answer = (
            payload: SearchPayload,
            options?: object,
          ): Effect.Effect<unknown, SearchFailure> =>
            Effect.flatMap(Ref.get(index), (state) => {
              switch (state._tag) {
                case "ComponentMissing":
                  return Effect.fail(
                    SearchComponentMissingError.make({
                      component: state.component,
                    }),
                  );
                case "Idle":
                  return Effect.andThen(
                    announce({ _tag: "Ready", updating: false }),
                    searchItems(payload, options),
                  );
                default:
                  return searchItems(payload, options);
              }
            });
          return overridingClient(inner, {
            SearchItems: answer,
            SearchIndexStatus: () => Ref.get(index),
            Changes: () =>
              Stream.merge(inner.Changes(), Stream.fromQueue(indexEvents)),
          });
        });
        const missing =
          yield* SubscriptionRef.make<SearchComponentMissing | null>({
            component: "search-tokenizer",
            cause: { kind: "pack-absent" },
          });
        const layerZoteroReadsResult = layerZoteroReads(client);
        const subscriptionRef = yield* SubscriptionRef.make(
          scopeState([library(USER_LIBRARY_ID)]),
        );
        const context = yield* Layer.build(
          layerTestItemLookup(
            layerZoteroReadsResult,
            layerLibraryScopeOf(subscriptionRef),
            {
              component: Layer.succeed(
                SearchComponent,
                SearchComponent.of({
                  missing: SubscriptionRef.get(missing),
                  changes: SubscriptionRef.changes(missing),
                }),
              ),
            },
          ),
        );
        const lookup = Context.get(context, ItemLookup);
        const reaches = (tag: SearchState["_tag"]) =>
          lookup.stateChanges.pipe(
            Stream.filter((state) => state._tag === tag),
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );

        const idle = yield* reaches("Idle");
        yield* SubscriptionRef.set(missing, null);
        yield* Fiber.join(idle);
        const searchResult = yield* lookup.search("Alpha");
        expect(searchResult).toEqual([]);
        const ready = yield* reaches("Ready");
        yield* announce({ _tag: "Idle" });

        const readyResult = yield* Fiber.join(ready);
        expect(Option.getOrThrow(readyResult)).toEqual({
          _tag: "Ready",
          updating: false,
        });
        expect(reads.searches.at(-1)).toMatchObject({ query: "", limit: 1 });
      }),
  );

  it.effect(
    "reads the search component again at each search of an open dialog, also from a component with no change stream",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const missing = yield* Ref.make<SearchComponentMissing | null>({
          component: "sqlite-engine",
          cause: { kind: "pack-absent" },
        });
        const layerZoteroReadsResult = layerZoteroReads(reads.client);
        const subscriptionRef = yield* SubscriptionRef.make(
          scopeState([library(USER_LIBRARY_ID)]),
        );
        const context = yield* Layer.build(
          layerTestItemLookup(
            layerZoteroReadsResult,
            layerLibraryScopeOf(subscriptionRef),
            {
              component: Layer.succeed(
                SearchComponent,
                SearchComponent.of({ missing: Ref.get(missing) }),
              ),
            },
          ),
        );
        const lookup = Context.get(context, ItemLookup);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const dialog = yield* lookup.openSession;
            const searchResult = yield* dialog.search("Alpha");
            expect(searchResult).toEqual([]);
            yield* Ref.set(missing, null);
            expect((yield* dialog.search("Alpha")).length).toBeGreaterThan(0);
            expect((yield* lookup.state)._tag).toBe("Ready");
          }),
        );
      }),
  );

  it.effect(
    "holds the progress of a build that the Worker announces, reads it after a search answered that the index builds, and holds Ready when the build ends",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const index = yield* Ref.make<SearchIndexState>({
          _tag: "Building",
          done: 3,
          total: 7,
        });
        const indexEvents = yield* Queue.unbounded<ChangeEvent>();
        const announce = (state: SearchIndexState) =>
          Effect.andThen(
            Ref.set(index, state),
            Queue.offer(indexEvents, { _tag: "search-index", state }),
          );
        const client = Effect.map(reads.client, (inner): ZoteroReadsClient => {
          const searchItems = inner.SearchItems as (
            payload: SearchPayload,
            options?: object,
          ) => Effect.Effect<unknown, SearchFailure>;
          const answer = (
            payload: SearchPayload,
            options?: object,
          ): Effect.Effect<unknown, SearchFailure> =>
            Effect.flatMap(Ref.get(index), (state) =>
              state._tag === "Building"
                ? Effect.fail(
                    SearchIndexBuilding.make({
                      done: state.done,
                      total: state.total,
                    }),
                  )
                : searchItems(payload, options),
            );
          return overridingClient(inner, {
            SearchItems: answer,
            SearchIndexStatus: () => Ref.get(index),
            Changes: () =>
              Stream.merge(inner.Changes(), Stream.fromQueue(indexEvents)),
          });
        });
        const { lookup } = yield* lookupOver({ ...reads, client });
        const reaches = (expected: SearchIndexState) =>
          Stream.runHead(
            Stream.filter(lookup.stateChanges, (state) =>
              isDeepStrictEqual(state, expected),
            ),
          );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* lookup.openSession;
            const searchResult = yield* session.search("Alpha");
            expect(searchResult).toEqual([]);
            const state = yield* lookup.state;
            expect(state).toEqual({
              _tag: "Building",
              done: 3,
              total: 7,
            });
            yield* announce({ _tag: "Building", done: 5, total: 7 });
            yield* reaches({ _tag: "Building", done: 5, total: 7 });
            yield* announce({ _tag: "Ready", updating: false });
            yield* reaches({ _tag: "Ready", updating: false });
            expect((yield* session.search("Alpha")).length).toBeGreaterThan(0);
          }),
        );
      }),
  );

  it.effect(
    "holds that the search index is not complete while the Worker says so, after a search answered it, and Ready once the Worker recovers",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const index = yield* Ref.make<SearchIndexState>({
          _tag: "Incomplete",
          problem: "disk I/O error",
        });
        const indexEvents = yield* Queue.unbounded<ChangeEvent>();
        const client = Effect.map(reads.client, (inner): ZoteroReadsClient => {
          const searchItems = inner.SearchItems as (
            payload: SearchPayload,
            options?: object,
          ) => Effect.Effect<unknown, SearchFailure>;
          const answer = (
            payload: SearchPayload,
            options?: object,
          ): Effect.Effect<unknown, SearchFailure> =>
            Effect.flatMap(Ref.get(index), (state) =>
              state._tag === "Incomplete"
                ? Effect.fail(
                    SearchIndexIncomplete.make({
                      message: `The search index is not complete: ${state.problem}`,
                    }),
                  )
                : searchItems(payload, options),
            );
          return overridingClient(inner, {
            SearchItems: answer,
            SearchIndexStatus: () => Ref.get(index),
            Changes: () =>
              Stream.merge(inner.Changes(), Stream.fromQueue(indexEvents)),
          });
        });
        const { lookup } = yield* lookupOver({ ...reads, client });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* lookup.openSession;
            const searchResult = yield* session.search("Alpha");
            expect(searchResult).toEqual([]);
            const stateResult = yield* lookup.state;
            expect(stateResult).toEqual({
              _tag: "Incomplete",
              problem: "disk I/O error",
            });
            const ready = yield* lookup.stateChanges.pipe(
              Stream.filter((state) => state._tag === "Ready"),
              Stream.runHead,
              Effect.forkChild({ startImmediately: true }),
            );
            const recovered: SearchIndexState = {
              _tag: "Ready",
              updating: false,
            };
            yield* Ref.set(index, recovered);
            yield* Queue.offer(indexEvents, {
              _tag: "search-index",
              state: recovered,
            });
            yield* Fiber.join(ready);
            expect((yield* session.search("Alpha")).length).toBeGreaterThan(0);
          }),
        );
      }),
  );

  it.effect("answers through SearchItems with the Library Scope's ids", () =>
    Effect.gen(function* () {
      const reads = yield* readsOver(() => seed(perLibraryRows()));
      const { lookup } = yield* lookupOver(reads, [
        library(USER_LIBRARY_ID),
        library(2),
      ]);

      const hits = yield* lookup.search("Alpha", { limit: 5 });

      expect(keys(hits)).toEqual(["LIBRARY2", "LIBRARY3"]);
      expect(hits[0]!.matches).toEqual([[0, 5]]);
      expect(reads.searches.at(-1)).toEqual({
        libraryIDs: [USER_LIBRARY_ID, 2],
        query: "Alpha",
        limit: 5,
      });
    }),
  );

  it.effect(
    "prioritizes and labels cited Items, forwarding them only for empty queries",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup } = yield* lookupOver(reads, [
          library(USER_LIBRARY_ID),
          library(2),
        ]);
        const session = yield* lookup.openSession;
        const cited = ["LIBRARY3g2"];
        const empty = yield* session.search(" ", { cited });
        expect(empty.map((hit) => [hit.item.indexedKey, hit.cited])).toEqual([
          ["LIBRARY3g2", true],
          ["LIBRARY2", false],
        ]);
        expect(reads.searches.at(-1)).toMatchObject({ cited });
        const typed = yield* session.search("Alpha", { cited });
        expect(typed.map((hit) => [hit.item.indexedKey, hit.cited])).toEqual([
          ["LIBRARY2", false],
          ["LIBRARY3g2", true],
        ]);
        expect(reads.searches.at(-1)).not.toHaveProperty("cited");
        expect((yield* session.search("")).every((hit) => !hit.cited)).toBe(
          true,
        );
      }),
  );

  it.effect(
    "searches the Libraries a search names in place of the Library Scope, a session's too",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup } = yield* lookupOver(reads, [
          library(USER_LIBRARY_ID),
          library(2),
        ]);

        const hits = yield* lookup.search("Alpha", { libraries: [library(2)] });
        expect(hits.map((hit) => [hit.item.key, hit.library])).toEqual([
          ["LIBRARY3", null],
        ]);
        expect(reads.searches.at(-1)?.libraryIDs).toEqual([2]);

        const session = yield* lookup.openSession;
        yield* session.search("Alpha", {
          libraries: [library(USER_LIBRARY_ID)],
        });
        expect(reads.searches.at(-1)?.libraryIDs).toEqual([USER_LIBRARY_ID]);
      }),
  );

  it.effect("labels hits only when two Libraries are in scope", () =>
    Effect.gen(function* () {
      const reads = yield* readsOver(() => seed(perLibraryRows()));
      const { lookup, setLibraries } = yield* lookupOver(reads);

      expect((yield* lookup.search("")).map((hit) => hit.library)).toEqual([
        null,
      ]);

      yield* setLibraries([library(USER_LIBRARY_ID), library(2)]);
      expect(
        (yield* lookup.search("")).map((hit) => hit.library?.libraryID),
      ).toEqual([USER_LIBRARY_ID, 2]);
    }),
  );

  it.effect(
    "takes labels from the scope it asked with, so a rename shows at once",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup, setLibraries } = yield* lookupOver(reads, [
          library(USER_LIBRARY_ID),
          library(2),
        ]);
        yield* lookup.search("");

        yield* setLibraries([
          library(USER_LIBRARY_ID),
          { ...library(2), name: "Renamed" },
        ]);
        const hits = yield* lookup.search("");

        expect(hits.map((hit) => hit.library?.name)).toEqual([null, "Renamed"]);
      }),
  );

  it.effect(
    "makes the next search after a scope change cover the new list only",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup, setLibraries } = yield* lookupOver(reads);
        expect((yield* lookup.search(""))[0]?.item.libraryID).toBe(
          USER_LIBRARY_ID,
        );

        yield* setLibraries([library(2)]);
        const hits = yield* lookup.search("");

        expect(hits.map((hit) => hit.item.libraryID)).toEqual([2]);
        expect(reads.searches.at(-1)?.libraryIDs).toEqual([2]);
      }),
  );

  it.effect(
    "returns empty hits for online refusals and reports only researcher searches",
    () =>
      Effect.gen(function* () {
        const prewarmed = yield* Deferred.make<void>();
        const attempts: { query: string; foreground: boolean }[] = [];
        const logs: { level: string; message: string }[] = [];
        const raw = yield* readsOver(() => seed(perLibraryRows()));
        const observed = {
          ...raw,
          client: Effect.map(raw.client, (client) => ({
            ...client,
            SearchItems: (({ query }: SearchPayload) =>
              Effect.gen(function* () {
                attempts.push({ query, foreground: yield* ReadRefusalNotice });
                if (query === "") yield* Deferred.succeed(prewarmed, undefined);
                return yield* ReadTooLarge.make({ reason: "queue" });
              })) as ZoteroReadsClient["SearchItems"],
          })),
        };
        yield* Effect.gen(function* () {
          const { lookup } = yield* lookupOver(observed);
          yield* Deferred.await(prewarmed);
          expect(attempts).toContainEqual({ query: "", foreground: false });
          const searchResult = yield* lookup.search("alpha");
          expect(searchResult).toEqual([]);
          const session = yield* lookup.openSession;
          const searchResult2 = yield* session.search("beta");
          expect(searchResult2).toEqual([]);
        }).pipe(
          Effect.provide(
            Logger.layer([
              Logger.make(({ logLevel, message }) => {
                logs.push({
                  level: logLevel,
                  message: [message].flat().join(" "),
                });
              }),
            ]),
          ),
          Effect.provideService(References.MinimumLogLevel, "Debug"),
        );
        expect(attempts).toContainEqual({ query: "alpha", foreground: true });
        expect(attempts).toContainEqual({ query: "beta", foreground: true });
        expect(logs).toContainEqual({
          level: "Debug",
          message: "Online library search refused",
        });
        expect(logs.some((log) => log.level === "Error")).toBe(false);
      }),
  );

  it.effect("answers empty when the database is unavailable", () =>
    Effect.gen(function* () {
      const reads = yield* readsOver(() => null);
      const { lookup } = yield* lookupOver(reads);

      const searchResult = yield* lookup.search("anything");
      expect(searchResult).toEqual([]);
    }),
  );

  it.effect(
    "answers empty without a request while no Library is in scope",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup, setLibraries } = yield* lookupOver(reads, null);

        const searchResult = yield* lookup.search("");
        expect(searchResult).toEqual([]);
        yield* setLibraries([]);
        const searchResult2 = yield* lookup.search("");
        expect(searchResult2).toEqual([]);
        expect(reads.searches).toEqual([]);
      }),
  );

  it.effect("answers empty for a limit of zero", () =>
    Effect.gen(function* () {
      const reads = yield* readsOver(() => seed(perLibraryRows()));
      const { lookup } = yield* lookupOver(reads);
      yield* Queue.take(reads.calls);
      const before = reads.searches.length;

      const searchResult = yield* lookup.search("", { limit: 0 });
      expect(searchResult).toEqual([]);
      expect(reads.searches).toHaveLength(before);
    }),
  );

  it.effect(
    "interrupts the previous request when the next keystroke searches, and answers both with the newest list",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup } = yield* lookupOver(reads, [
          library(USER_LIBRARY_ID),
          library(2),
        ]);
        yield* lookup.search("");
        const session = yield* lookup.openSession;
        const gate = yield* reads.gateSearch;

        const first = yield* Effect.forkChild(session.search("Alpha"));
        yield* gate.entered;
        const second = yield* session.search("LIBRARY3");

        expect(keys(second)).toEqual(["LIBRARY3"]);
        const firstResult = yield* Fiber.join(first);
        expect(keys(firstResult)).toEqual(["LIBRARY3"]);
        expect(reads.interrupted).toEqual(["Alpha"]);
      }),
  );

  it.effect(
    "answers a chain of interrupted keystrokes with the newest list",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup } = yield* lookupOver(reads, [
          library(USER_LIBRARY_ID),
          library(2),
        ]);
        yield* lookup.search("");
        const session = yield* lookup.openSession;
        const gates = [yield* reads.gateSearch, yield* reads.gateSearch];

        const first = yield* Effect.forkChild(session.search("A"));
        yield* gates[0]!.entered;
        const second = yield* Effect.forkChild(session.search("Al"));
        yield* gates[1]!.entered;
        const third = yield* session.search("LIBRARY2");

        const answers = [yield* Fiber.join(first), yield* Fiber.join(second)];
        expect([...answers, third].map(keys)).toEqual([
          ["LIBRARY2"],
          ["LIBRARY2"],
          ["LIBRARY2"],
        ]);
        expect(reads.interrupted).toEqual(["A", "Al"]);
      }),
  );

  it.effect("runs two sessions side by side, each answering its own list", () =>
    Effect.gen(function* () {
      const reads = yield* readsOver(() => seed(perLibraryRows()));
      const { lookup } = yield* lookupOver(reads, [
        library(USER_LIBRARY_ID),
        library(2),
      ]);
      yield* lookup.search("");
      const picker = yield* lookup.openSession;
      const suggester = yield* lookup.openSession;
      const gates = [yield* reads.gateSearch, yield* reads.gateSearch];

      const first = yield* Effect.forkChild(picker.search("Alpha"));
      yield* gates[0]!.entered;
      const second = yield* Effect.forkChild(suggester.search("LIBRARY3"));
      yield* gates[1]!.entered;
      for (const gate of gates) yield* gate.open;

      const firstResult = yield* Fiber.join(first);
      expect(keys(firstResult)).toEqual(["LIBRARY2", "LIBRARY3"]);
      const secondResult = yield* Fiber.join(second);
      expect(keys(secondResult)).toEqual(["LIBRARY3"]);
      expect(reads.interrupted).toEqual([]);
    }),
  );

  it.effect(
    "answers each one-shot search with its own list, beside a session's keystrokes and each other",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup } = yield* lookupOver(reads, [
          library(USER_LIBRARY_ID),
          library(2),
        ]);
        yield* lookup.search("");
        const session = yield* lookup.openSession;
        const gates = [
          yield* reads.gateSearch,
          yield* reads.gateSearch,
          yield* reads.gateSearch,
        ];

        const recent = yield* Effect.forkChild(lookup.search("", { limit: 1 }));
        yield* gates[0]!.entered;
        const other = yield* Effect.forkChild(lookup.search("LIBRARY3"));
        yield* gates[1]!.entered;
        const keystroke = yield* Effect.forkChild(session.search("Alpha"));
        yield* gates[2]!.entered;
        const searchResult = yield* session.search("LIBRARY2");
        expect(searchResult).toHaveLength(1);
        for (const gate of gates) yield* gate.open;

        const recentResult = yield* Fiber.join(recent);
        expect(keys(recentResult)).toEqual(["LIBRARY2"]);
        const otherResult = yield* Fiber.join(other);
        expect(keys(otherResult)).toEqual(["LIBRARY3"]);
        const keystrokeResult = yield* Fiber.join(keystroke);
        expect(keys(keystrokeResult)).toEqual(["LIBRARY2"]);
        expect(reads.interrupted).toEqual(["Alpha"]);
      }),
  );

  it.effect(
    "interrupts a session's pending search on close, and answers it and every later search empty",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup } = yield* lookupOver(reads);
        yield* lookup.search("");
        const sessionScope = yield* Scope.make();
        const session = yield* Scope.provide(lookup.openSession, sessionScope);
        const gate = yield* reads.gateSearch;

        const pending = yield* Effect.forkChild(session.search("Alpha"));
        yield* gate.entered;
        yield* Scope.close(sessionScope, Exit.void);

        const pendingResult = yield* Fiber.join(pending);
        expect(pendingResult).toEqual([]);
        expect(reads.interrupted).toEqual(["Alpha"]);
        const before = reads.searches.length;
        const searchResult = yield* session.search("Alpha");
        expect(searchResult).toEqual([]);
        expect(reads.searches).toHaveLength(before);
      }),
  );

  it.effect("prewarms with an empty query and a limit of one on start", () =>
    Effect.gen(function* () {
      const reads = yield* readsOver(() => seed(perLibraryRows()));
      yield* lookupOver(reads);

      const item = yield* Queue.take(reads.calls);
      expect(item).toEqual({
        libraryIDs: [USER_LIBRARY_ID],
        query: "",
        uses: {},
        limit: 1,
      });
      expect(reads.searches).toHaveLength(1);
    }),
  );

  it.effect("prewarms the new list on a Library Scope change", () =>
    Effect.gen(function* () {
      const reads = yield* readsOver(() => seed(perLibraryRows()));
      const { setLibraries } = yield* lookupOver(reads);
      yield* Queue.take(reads.calls);

      yield* setLibraries([library(USER_LIBRARY_ID), library(2)]);

      expect(reads.searches.at(-1)).toEqual({
        libraryIDs: [USER_LIBRARY_ID, 2],
        query: "",
        uses: {},
        limit: 1,
      });
    }),
  );

  it.effect(
    "keeps a pending search running through a rename and its prewarm",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup, setLibraries } = yield* lookupOver(reads, [
          library(USER_LIBRARY_ID),
          library(2),
        ]);
        yield* lookup.search("");
        const session = yield* lookup.openSession;
        const gate = yield* reads.gateSearch;

        const search = yield* Effect.forkChild(session.search("Alpha"));
        yield* gate.entered;
        yield* setLibraries([
          library(USER_LIBRARY_ID),
          { ...library(2), name: "Renamed" },
        ]);
        yield* gate.open;

        const searchResult = yield* Fiber.join(search);
        expect(searchResult).toHaveLength(2);
        expect(reads.interrupted).toEqual([]);
      }),
  );

  it.effect(
    "drops a pending search's answer when a database switch gives its local id to another group",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const group = (groupID: number): AvailableLibrary => ({
          selector: { type: "group", groupID },
          libraryID: 2,
          name: `Group ${groupID}`,
        });
        const { lookup, setLibraries } = yield* lookupOver(reads, [group(10)]);
        yield* lookup.search("");
        const session = yield* lookup.openSession;
        const gate = yield* reads.gateSearch;

        const search = yield* Effect.forkChild(session.search("Alpha"));
        yield* gate.entered;
        yield* setLibraries([group(20)]);

        const searchResult = yield* Fiber.join(search);
        expect(searchResult).toEqual([]);
        expect(reads.interrupted).toEqual(["Alpha"]);
      }),
  );

  it.effect(
    "drops the pending search of every open session when the scope changes",
    () =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup, setLibraries } = yield* lookupOver(reads);
        yield* lookup.search("");
        const picker = yield* lookup.openSession;
        const suggester = yield* lookup.openSession;
        const gates = [yield* reads.gateSearch, yield* reads.gateSearch];

        const pending = [
          yield* Effect.forkChild(picker.search("Alpha")),
          yield* Effect.forkChild(suggester.search("LIBRARY2")),
        ];
        for (const gate of gates) yield* gate.entered;
        yield* setLibraries([library(2)]);

        const all = yield* Fiber.joinAll(pending);
        expect(all).toEqual([[], []]);
        expect(reads.interrupted.toSorted()).toEqual(["Alpha", "LIBRARY2"]);
      }),
  );

  it.effect.each<[string, readonly AvailableLibrary[]]>([
    ["another Library", [library(2)]],
    ["no Library", []],
  ])(
    "drops a pending search's answer when the scope changes to %s",
    ([, libraries]) =>
      Effect.gen(function* () {
        const reads = yield* readsOver(() => seed(perLibraryRows()));
        const { lookup, setLibraries } = yield* lookupOver(reads);
        yield* lookup.search("");
        const gate = yield* reads.gateSearch;

        const search = yield* Effect.forkChild(lookup.search("Alpha"));
        yield* gate.entered;
        yield* setLibraries(libraries);

        const searchResult = yield* Fiber.join(search);
        expect(searchResult).toEqual([]);
        expect(reads.interrupted).toEqual(["Alpha"]);
      }),
  );
});

const lookupOver = Effect.fnUntraced(function* (
  reads: ObservedReads,
  libraries: readonly AvailableLibrary[] | null = [library(USER_LIBRARY_ID)],
) {
  const state = yield* SubscriptionRef.make(scopeState(libraries));
  const notifier = testNotifier();
  const contextResult = yield* Layer.build(layerZoteroReads(reads.client));
  const zoteroReads = Layer.succeedContext(contextResult);
  const context = yield* Layer.build(
    layerTestItemLookup(zoteroReads, layerLibraryScopeOf(state), {
      notifier: notifier.layer,
    }),
  );
  return {
    notices: () =>
      notifier.notices.map(({ messages }) => noticeText(messages[0]!)),
    lookup: Context.get(context, ItemLookup),
    setLibraries: (next: readonly AvailableLibrary[]) =>
      Effect.gen(function* () {
        yield* SubscriptionRef.set(state, scopeState(next));
        if (next.length === 0) return;
        const libraryIDs = next.map((entry) => entry.libraryID);
        yield* Queue.take(reads.calls).pipe(
          Effect.repeat({
            until: (call) =>
              call.limit === 1 &&
              call.query === "" &&
              isDeepStrictEqual(call.libraryIDs, libraryIDs),
          }),
        );
      }),
  };
});

interface SearchPayload {
  libraryIDs: readonly number[];
  query: string;
  limit: number;
}

interface Gate {
  readonly entered: Effect.Effect<void>;
  readonly open: Effect.Effect<void>;
}

interface ObservedReads {
  readonly client: Effect.Effect<ZoteroReadsClient, never, Scope.Scope>;
  readonly searches: SearchPayload[];
  readonly calls: Queue.Queue<SearchPayload>;
  readonly interrupted: string[];
  readonly gateSearch: Effect.Effect<Gate>;
}

const readsOver = Effect.fnUntraced(function* (
  seedFor: (open: number) => string | null,
  handlers?: Partial<HandlersOptions>,
) {
  const searches: SearchPayload[] = [];
  const interrupted: string[] = [];
  const calls = yield* Queue.unbounded<SearchPayload>();
  const gates: {
    entered: Deferred.Deferred<void>;
    open: Deferred.Deferred<void>;
  }[] = [];

  const wrap = (client: ZoteroReadsClient): ZoteroReadsClient =>
    overridingClient(client, {
      SearchItems: (payload: SearchPayload, options?: object) => {
        searches.push(payload);
        const gate = gates.shift();
        const call = (
          client.SearchItems as (
            payload: SearchPayload,
            options?: object,
          ) => Effect.Effect<unknown, SearchFailure>
        )(payload, options);
        return Queue.offer(calls, payload).pipe(
          Effect.andThen(
            gate
              ? Deferred.succeed(gate.entered, undefined).pipe(
                  Effect.andThen(Deferred.await(gate.open)),
                )
              : Effect.void,
          ),
          Effect.andThen(call),
          Effect.onInterrupt(() =>
            Effect.sync(() => interrupted.push(payload.query)),
          ),
        );
      },
    });

  const reads: ObservedReads = {
    client: Effect.map(
      inProcessClient(layerRcRef(memoryOpener(seedFor).open), handlers),
      (client) => wrap(client),
    ),
    searches,
    calls,
    interrupted,
    gateSearch: Effect.gen(function* () {
      const gate = {
        entered: yield* Deferred.make<void>(),
        open: yield* Deferred.make<void>(),
      };
      gates.push(gate);
      return {
        entered: Deferred.await(gate.entered),
        open: Effect.asVoid(Deferred.succeed(gate.open, undefined)),
      };
    }),
  };
  return reads;
});

function perLibraryRows(): {
  key: string;
  itemID: number;
  libraryID: number;
}[] {
  return [USER_LIBRARY_ID, 2].map((libraryID) => ({
    key: `LIBRARY${libraryID + 1}`,
    itemID: libraryID * 100,
    libraryID,
  }));
}

function seed(
  rows: readonly { key: string; itemID: number; libraryID: number }[],
  title = "Alpha",
): string {
  const items = rows
    .map(
      (r) =>
        `(${r.itemID}, 1, '2024-01-01 00:00:00', '2024-01-0${r.libraryID === USER_LIBRARY_ID ? 2 : 1} 00:00:00', ${r.libraryID}, '${r.key}')`,
    )
    .join(", ");
  const data = rows.map((r) => `(${r.itemID}, 10, 1)`).join(", ");
  return `
    insert into libraries (libraryID, type, version, clientVersion)
      values (1, 'user', 1, 0), (2, 'group', 1, 0);
    insert into groups (groupID, libraryID, name) values (2, 2, 'Group 2');
    insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle');
    insert into fieldsCombined (fieldID, fieldName, custom) values (10, 'title', 0);
    insert into itemDataValues (valueID, value) values (1, '${title}');
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      values ${items};
    insert into itemData (itemID, fieldID, valueID) values ${data};
  `;
}

function library(libraryID: number): AvailableLibrary {
  return libraryID === USER_LIBRARY_ID
    ? { selector: { type: "personal" }, libraryID, name: null }
    : {
        selector: { type: "group", groupID: libraryID },
        libraryID,
        name: `Group ${libraryID}`,
      };
}
