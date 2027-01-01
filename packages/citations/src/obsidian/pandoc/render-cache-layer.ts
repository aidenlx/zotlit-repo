import type { CitationGroup } from "#core/pandoc/citations.ts";
import type {
  CslStyleRequest,
  ResolvedCslStyle,
} from "#core/pandoc/csl-style.ts";
import type { FormatRequest } from "#obsidian/citation-engine/engine.ts";
import type { QueryFunction } from "@tanstack/query-core";
import { hashKey } from "@tanstack/query-core";
import {
  Cause,
  Effect,
  Fiber,
  Layer,
  Option,
  PubSub,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";

import type { CslItemData } from "@zotlit/db";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { CitationStyles } from "./citation-styles.ts";
import {
  effectivePresentation,
  vaultPresentation,
} from "./document-presentation.ts";
import { ProfileStyles } from "./profile-styles.ts";
import type {
  BibliographyRenderEvent,
  BibliographyRenderState,
  ReadOptions,
  RenderPresentation,
} from "./render-cache.ts";
import { BibliographyRender } from "./render-cache.ts";

import { styleHasEntryMarkers } from "#core/pandoc/csl-style.ts";
import { prepareItems } from "#core/pandoc/prepare-items.ts";
import { CitationEngine } from "#obsidian/citation-engine/service.ts";

const BIBLIOGRAPHY_RENDER = "bibliography-render";

const CITATION_RENDER = "citation-render";

type RenderStyle = Exclude<ResolvedCslStyle, { kind: "failed" }>;

export const layerBibliographyRender = Layer.effect(
  BibliographyRender,
  Effect.gen(function* () {
    const reads = yield* ZoteroReads;
    const engine = yield* CitationEngine;
    const styles = yield* CitationStyles;
    const settings = yield* PluginSettings;
    const profile = yield* ProfileStyles;
    const queries = yield* QueryClients;
    const scope = yield* Scope.Scope;
    const { runPromise } = yield* scopedBridge;
    let closed = false;
    const current = yield* settings.current;
    const state = yield* SubscriptionRef.make<BibliographyRenderState>({
      vaultPresentation: vaultPresentation(current, profile),
      missingStyle: null,
    });
    const events = yield* Effect.acquireRelease(
      PubSub.unbounded<BibliographyRenderEvent>(),
      (pubsub) => PubSub.shutdown(pubsub),
    );
    const recover = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not update bibliography renders", cause),
        ),
      );
    const invalidate = Effect.fn("BibliographyRender.invalidate")(function* () {
      if (closed) return;
      yield* Effect.logDebug("Bibliography renders went stale");
      for (const prefix of [BIBLIOGRAPHY_RENDER, CITATION_RENDER])
        yield* queries.invalidate([prefix]);
      yield* PubSub.publish(events, { _tag: "invalidated" });
    });
    const listen = <A>(
      stream: Stream.Stream<A>,
      handle: (value: A) => Effect.Effect<unknown>,
    ) =>
      Stream.runForEach(stream, (value) => recover(handle(value))).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
    yield* listen(
      profile.changes.pipe(
        Stream.drop(1),
        Stream.filter((outcome) => outcome.state !== "running"),
      ),
      () => invalidate(),
    );
    yield* listen(reads.events, (event) =>
      event._tag === "changed" ? invalidate() : Effect.void,
    );
    yield* listen(styles.changes, () => invalidate());
    yield* listen(
      settings.changes,
      Effect.fn("BibliographyRender.applySettings")(function* (saved) {
        const next = vaultPresentation(saved, profile);
        const before = yield* SubscriptionRef.get(state);
        if (
          before.vaultPresentation.styleId === next.styleId &&
          before.vaultPresentation.locale === next.locale
        )
          return;
        yield* SubscriptionRef.set(state, {
          ...before,
          vaultPresentation: next,
        });
        yield* Effect.logInfo("Citation presentation settings changed").pipe(
          Effect.annotateLogs({ styleId: next.styleId, locale: next.locale }),
        );
        yield* invalidate();
      }),
    );
    yield* listen(
      queries.changes,
      Effect.fn("BibliographyRender.settled")(function* (change) {
        if (
          change.key[0] !== BIBLIOGRAPHY_RENDER &&
          change.key[0] !== CITATION_RENDER
        )
          return;
        const key = renderKeyOf(change.key);
        if (change.changed)
          yield* PubSub.publish(events, { _tag: "changed", key });
        yield* PubSub.publish(events, {
          _tag: "settled",
          key,
          held: change.held,
        });
      }),
    );
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        closed = true;
        yield* PubSub.shutdown(state.pubsub);
      }),
    );
    yield* Effect.logInfo("Vault citation presentation selected").pipe(
      Effect.annotateLogs({
        ...(yield* SubscriptionRef.get(state)).vaultPresentation,
      }),
    );

    const prepare = Effect.fn("BibliographyRender.prepare")(
      function* (presentation: RenderPresentation | undefined) {
        const selected = (yield* SubscriptionRef.get(state)).vaultPresentation;
        const request = effectivePresentation(presentation ?? {}, selected);
        const style = yield* styles.resolve(request);
        if (style.kind !== "failed") return { request, style };
        yield* Effect.logDebug(
          "Cannot resolve the requested citation style",
        ).pipe(
          Effect.annotateLogs({
            styleId: style.styleId,
            parentId: style.parentId,
            reason: style.reason,
          }),
        );
        yield* SubscriptionRef.updateSome(state, (before) =>
          !closed &&
          style.styleId === before.vaultPresentation.styleId &&
          before.missingStyle === null
            ? Option.some({ ...before, missingStyle: style.styleId })
            : Option.none(),
        );
        return { reason: "style-missing" } as const;
      },
      withLogCategory("pandoc", "render-cache"),
    );
    const runBibliography = Effect.fn("BibliographyRender.runBibliography")(
      function* (items: readonly CslItemData[], style: RenderStyle) {
        if (items.length === 0) return { entries: [], hasEntryMarkers: false };
        const entries = yield* engine.bibliography({
          items: prepareItems(
            items,
            style.kind === "installed" ? style.xml : undefined,
          ),
          ...engineStyle(style),
        });
        const hasEntryMarkers =
          (style.kind === "installed" && styleHasEntryMarkers(style.xml)) ||
          entries.some((entry) => entry.marker !== undefined);
        yield* Effect.logDebug("Bibliography rendered").pipe(
          Effect.annotateLogs({ count: entries.length, hasEntryMarkers }),
        );
        return { entries, hasEntryMarkers };
      },
      Effect.tapError((error) =>
        Effect.logWarning("Cannot format the bibliography").pipe(
          Effect.annotateLogs({ error }),
        ),
      ),
    );
    const runCitations = Effect.fn("BibliographyRender.runCitations")(
      function* (
        citations: readonly CitationGroup[],
        items: readonly CslItemData[],
        style: RenderStyle,
      ) {
        if (citations.length === 0) return [];
        const rendered = yield* engine.citations({
          citations,
          items: prepareItems(
            items,
            style.kind === "installed" ? style.xml : undefined,
          ),
          ...engineStyle(style),
        });
        yield* Effect.logDebug("Citations rendered").pipe(
          Effect.annotateLogs({ count: rendered.length }),
        );
        return rendered;
      },
      Effect.tapError((error) =>
        Effect.logWarning("Cannot format the citations").pipe(
          Effect.annotateLogs({ error }),
        ),
      ),
    );
    const askThenPeek = Effect.fn("BibliographyRender.askThenPeek")(function* <
      T,
    >(key: readonly string[], render: QueryFunction<T>) {
      if (closed) return null;
      const asking = yield* Effect.forkIn(queries.ask(key, render), scope, {
        startImmediately: true,
      });
      const held = yield* queries.peek<T>(key);
      if (held !== null) return held;
      yield* Fiber.join(asking);
      return yield* queries.peek<T>(key);
    });
    return BibliographyRender.of({
      state: SubscriptionRef.get(state),
      changes: SubscriptionRef.changes(state),
      events: Stream.fromPubSub(events),
      render: Effect.fn("BibliographyRender.render")(
        function* (items, presentation) {
          const prepared = yield* prepare(presentation);
          if (prepared.reason !== undefined)
            return { kind: "unavailable", reason: prepared.reason };
          const key = renderKey({ ...prepared, items });
          const record = yield* askThenPeek(
            [BIBLIOGRAPHY_RENDER, key],
            ({ signal }) =>
              runPromise(runBibliography(items, prepared.style), { signal }),
          );
          return record === null
            ? { kind: "unavailable", reason: "failed" }
            : { kind: "held", key, record };
        },
      ),
      renderCitations: Effect.fn("BibliographyRender.renderCitations")(
        function* (citations, items, presentation) {
          const prepared = yield* prepare(presentation);
          if (prepared.reason !== undefined)
            return { kind: "unavailable", reason: prepared.reason };
          const key = renderKey({ ...prepared, items, citations });
          const record = yield* askThenPeek(
            [CITATION_RENDER, key],
            ({ signal }) =>
              runPromise(runCitations(citations, items, prepared.style), {
                signal,
              }),
          );
          return record === null
            ? { kind: "unavailable", reason: "failed" }
            : { kind: "held", key, record };
        },
      ),
      readBibliography: Effect.fn("BibliographyRender.readBibliography")(
        function* (items, { presentation }: ReadOptions = {}) {
          const prepared = yield* prepare(presentation);
          if (prepared.reason !== undefined) return null;
          return yield* queries.readFresh(
            [BIBLIOGRAPHY_RENDER, renderKey({ ...prepared, items })],
            ({ signal }) =>
              runPromise(runBibliography(items, prepared.style), { signal }),
          );
        },
      ),
      readCitations: Effect.fn("BibliographyRender.readCitations")(function* (
        citations,
        items,
        { presentation }: ReadOptions = {},
      ) {
        const prepared = yield* prepare(presentation);
        if (prepared.reason !== undefined) return null;
        return yield* queries.readFresh(
          [CITATION_RENDER, renderKey({ ...prepared, items, citations })],
          ({ signal }) =>
            runPromise(runCitations(citations, items, prepared.style), {
              signal,
            }),
        );
      }),
    });
  }).pipe(withLogCategory("pandoc", "render-cache")),
);

export function engineStyle(
  style: RenderStyle,
): Pick<FormatRequest, "style" | "locale"> {
  return style.kind === "installed"
    ? { style: { kind: "xml", xml: style.xml } }
    : { style: { kind: "default" }, locale: style.locale };
}

function renderKey({
  request,
  style,
  items,
  citations = [],
}: {
  request: CslStyleRequest;
  style: RenderStyle;
  items: readonly CslItemData[];
  citations?: readonly CitationGroup[];
}): string {
  return hashKey([
    request.styleId ?? "",
    style.kind === "installed" ? (style.parentId ?? "") : "",
    request.locale ?? "",
    style.kind === "installed" ? style.xml : "",
    items,
    citations,
  ]);
}

function renderKeyOf(key: readonly unknown[]): string {
  return String(key[1]);
}
