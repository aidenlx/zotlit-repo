import type { ResolvedCslStyle } from "#core/pandoc/csl-style.ts";
import type {
  CitationsRequest,
  FormatRequest,
} from "#obsidian/citation-engine/engine.ts";
import {
  Cause,
  Effect,
  Equal,
  Layer,
  Option,
  PubSub,
  Stream,
  SubscriptionRef,
} from "effect";

import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import {
  HeldReadFailed,
  QueryClients,
} from "@zotlit/plugin-services/core/query-client/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { CitationStyles } from "./citation-styles.ts";
import {
  effectivePresentation,
  vaultPresentation,
} from "./document-presentation.ts";
import { ProfileStyles } from "./profile-styles.ts";
import type {
  BibliographyRenderState,
  NoteRender,
  NoteRenderRequest,
  ReadOptions,
  RenderPresentation,
} from "./render-cache.ts";
import { BibliographyRender } from "./render-cache.ts";

import { styleHasEntryMarkers } from "#core/pandoc/csl-style.ts";
import { prepareItems } from "#core/pandoc/prepare-items.ts";
import { CitationEngine } from "#obsidian/citation-engine/service.ts";

const BIBLIOGRAPHY_RENDER = "bibliography-render";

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
    const { runPromise } = yield* scopedBridge;
    let closed = false;
    const current = yield* settings.current;
    const state = yield* SubscriptionRef.make<BibliographyRenderState>({
      vaultPresentation: vaultPresentation(current, profile),
      missingStyle: null,
    });
    const invalidated = yield* Effect.acquireRelease(
      PubSub.unbounded<void>(),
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
      yield* queries.invalidate([BIBLIOGRAPHY_RENDER]);
      yield* PubSub.publish(invalidated, undefined);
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
        return null;
      },
      withLogCategory("pandoc", "render-cache"),
    );
    let previewOrder:
      | {
          request: CitationsRequest;
          result: Omit<NoteRender, "hasEntryMarkers">;
        }
      | undefined;
    const renderCitations = Effect.fnUntraced(function* (
      request: CitationsRequest,
      preview = false,
    ) {
      if (
        !preview &&
        previewOrder &&
        Equal.equals(request, previewOrder.request)
      ) {
        const { result } = previewOrder;
        previewOrder = undefined;
        return result;
      }
      const result = yield* engine.citations(request);
      if (preview && result.entryOrder) previewOrder = { request, result };
      return result;
    });
    const run = Effect.fn("BibliographyRender.run")(
      function* (
        { notePath, items, citations }: NoteRenderRequest,
        style: RenderStyle,
        {
          includeBibliography,
          listKey,
          preview,
        }: {
          includeBibliography: boolean;
          listKey: readonly unknown[];
          preview?: boolean;
        },
      ) {
        if (
          items.length === 0 ||
          (citations?.length === 0 && !includeBibliography)
        )
          return { citations: [], entries: [], hasEntryMarkers: false };
        const request = {
          items: prepareItems(
            items,
            style.kind === "installed" ? style.xml : undefined,
          ),
          ...engineStyle(style),
        };
        const cached =
          queries.client.getQueryState<Omit<NoteRender, "citations">>(listKey);
        const held = cached?.isInvalidated ? undefined : cached?.data;
        const reuse =
          held && (!includeBibliography || held.entryOrder === undefined);
        const result: Omit<NoteRender, "hasEntryMarkers"> =
          citations !== undefined && citations.length > 0
            ? yield* renderCitations(
                {
                  ...request,
                  notePath,
                  citations,
                  includeBibliography: includeBibliography && !reuse,
                  hasEntryOrder: reuse === true,
                },
                preview,
              )
            : { citations: [], entries: yield* engine.bibliography(request) };
        if (held && reuse) return { ...held, citations: result.citations };
        const hasEntryMarkers =
          (style.kind === "installed" && styleHasEntryMarkers(style.xml)) ||
          result.entries.some((entry) => entry.marker !== undefined);
        yield* Effect.logDebug("References rendered").pipe(
          Effect.annotateLogs({
            citations: result.citations.length,
            entries: result.entries.length,
            hasEntryMarkers,
          }),
        );
        if (
          !preview &&
          citations !== undefined &&
          citations.length > 0 &&
          (includeBibliography || result.entryOrder)
        ) {
          queries.client.setQueryData(listKey, {
            entries: result.entries,
            entryOrder: result.entryOrder,
            hasEntryMarkers,
          });
        }
        return { ...result, hasEntryMarkers };
      },
      Effect.tapError((error) =>
        Effect.logWarning("Cannot format references").pipe(
          Effect.annotateLogs({ error }),
        ),
      ),
    );
    return BibliographyRender.of({
      state: SubscriptionRef.get(state),
      changes: SubscriptionRef.changes(state),
      invalidated: Stream.fromPubSub(invalidated),
      styleAvailable: Effect.fn("BibliographyRender.styleAvailable")(
        function* (presentation) {
          const prepared = yield* prepare(presentation);
          return prepared !== null;
        },
      ),
      read: Effect.fn("BibliographyRender.read")(function* (
        request,
        { presentation, preview }: ReadOptions = {},
      ) {
        const prepared = yield* prepare(presentation);
        if (prepared === null) return null;
        const includeBibliography =
          request.citations === undefined ||
          request.includeBibliography === true;
        const listKey = [
          BIBLIOGRAPHY_RENDER,
          prepared.request,
          prepared.style,
          request.items,
          [
            ...new Set(
              request.citations?.flatMap((group) =>
                group.map((item) => item.citationId),
              ),
            ),
          ],
        ];
        const render = run(request, prepared.style, {
          includeBibliography,
          listKey,
          preview,
        });
        if (preview)
          return yield* render.pipe(
            Effect.mapError((cause) =>
              HeldReadFailed.make({ message: cause.message, cause }),
            ),
          );
        return yield* queries.readFresh(
          [
            ...listKey,
            request.notePath,
            request.citations ?? [],
            includeBibliography,
          ],
          ({ signal }) => runPromise(render, { signal }),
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
