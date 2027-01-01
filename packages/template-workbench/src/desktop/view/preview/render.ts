import type {
  PartialContext,
  PartialPreviewSelection,
  RenderCallerSource,
  TemplateRenderResult,
  RenderRequest,
  RenderDiagnostic,
} from "#core/render/index.ts";
import type { PreviewCitation } from "#obsidian/view/preview/citations.ts";
import { Cause, DateTime, Effect, Exit } from "effect";
import type { App } from "obsidian";
import { parseYaml, stringifyYaml } from "obsidian";

import { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import { BibliographyRender } from "@zotlit/citations/obsidian/pandoc/render-cache.ts";
import { DEFAULT_CITATION_VARIANT, withAnnotationCitation } from "@zotlit/db";
import type {
  AnnotationTemplateContext,
  CitationTemplateData,
  NoteTemplateContext,
} from "@zotlit/db";
import type { ContractRoot } from "@zotlit/db";
import { plainTemplateError } from "@zotlit/notes/core/template/errors.ts";
import {
  applyComposedFrontmatter,
  composeLiteratureNote,
  prepareLiteratureNote,
} from "@zotlit/notes/obsidian/note-feature/compose.ts";
import type { NoteNameDocument } from "@zotlit/notes/obsidian/note-feature/note-path.ts";
import { resolveProfileDocument } from "@zotlit/notes/obsidian/note-feature/note-reads.ts";
import { bindProfile } from "@zotlit/notes/obsidian/profile/bindings.ts";
import type { ProfileOperationError } from "@zotlit/notes/obsidian/profile/service.ts";
import { bindUnvalidatedDraftProfile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import { annotationCitation as renderAnnotationCitation } from "@zotlit/notes/obsidian/template/annotation-render.ts";
import type {
  TemplateDataError,
  TemplateDataLoadResult,
} from "@zotlit/notes/obsidian/template/data.ts";
import {
  readNoteContext,
  readTemplateData,
  readCitationData,
  withSettings,
} from "@zotlit/notes/obsidian/template/data.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import type {
  ResolvedLiteratureNoteTemplate,
  TemplateFailure,
  TemplateOperations,
} from "@zotlit/notes/obsidian/template/service.ts";
import { syncTemplate } from "@zotlit/notes/obsidian/template/sync-template.ts";
import { previewFileDiagnostics } from "@zotlit/notes/obsidian/template/zotero-files.ts";
import { readLiveText } from "@zotlit/obsidian-kit/effect-live-text.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { DEFAULT_PROFILE } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import { FIELD_DOCUMENT_LANGUAGE } from "@zotlit/plugin-kernel/constants.ts";
import { isLanguageTag } from "@zotlit/plugin-kernel/language-tag.ts";
import type { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { replaceSuffixMarkers, resolveNoteRelPath } from "@zotlit/templates";
import {
  parseLiteratureNoteTemplate,
  parsePlainTemplateDocument,
} from "@zotlit/templates/facade";
import type { FrontmatterMergeConflictHandler } from "@zotlit/templates/frontmatter-merge";

import { restoreTemplateData } from "#core/render/index.ts";
import {
  citationExampleData,
  emptyRender,
  engineEvidence,
  failedRender,
  filenameErrorDiagnostic,
  propertyErrorDiagnostic,
  renderFailureDiagnosticWithCallSite,
  renderIdentity,
  retainOutputs,
  sampleItemCitation,
  SAMPLE_ANNOTATIONS,
} from "#core/render/index.ts";
import { previewPropertyRows } from "#obsidian/cli/check-profile.ts";
import {
  plannedNotePath,
  previewBaseline,
  previewUpdatedBody,
} from "#obsidian/cli/preview-baseline.ts";
import { PreviewDataUnavailable } from "#obsidian/view/errors.ts";
import { renderDraftCitations } from "#obsidian/view/preview/citations.ts";

export interface PreviewRenderDeps {
  readonly app: App;
  readonly registry: ViewRegistryHandle;
}

interface RenderEnvironment {
  app: App;
  settings: Readonly<Settings>;
  templates: Pick<
    TemplateOperations,
    | "render"
    | "renderCitation"
    | "renderCitationSource"
    | "renderPartialSource"
    | "prepareLiteratureNoteTemplateSource"
    | "frontmatterFields"
    | "javascriptTemplatesEnabled"
  >;
  dataSettings?: Readonly<Settings>;
  dataDocument?: NoteNameDocument;
}

const renderEnvironment = Effect.gen(function* () {
  const template = yield* Template;
  const context = yield* Effect.context<never>();
  const run = Effect.runSyncWith(context);
  const read = <A, E>(effect: Effect.Effect<A, E>): A => {
    const exit = run(Effect.exit(effect));
    if (Exit.isFailure(exit))
      throw plainTemplateError(Cause.squash(exit.cause));
    return exit.value;
  };
  const templates: RenderEnvironment["templates"] = {
    ...(yield* syncTemplate),
    renderCitationSource: (source, data) =>
      read(template.renderCitationSource(source, data)),
    renderPartialSource: (source, data, options) =>
      read(template.renderPartialSource(source, data, options)),
    prepareLiteratureNoteTemplateSource: (source) =>
      read(template.prepareLiteratureNoteTemplateSource(source)),
    javascriptTemplatesEnabled: yield* template.javascriptTemplatesEnabled,
  };
  return { settings: yield* (yield* PluginSettings).current, templates };
});

type PreviewDataFailure =
  | ProfileOperationError
  | TemplateDataError
  | PreviewDataUnavailable;

export type PreviewPartialFailure = PreviewDataFailure | TemplateFailure;

const loadTemplateData = (
  deps: RenderEnvironment,
  key: string,
  root: ContractRoot,
) => {
  const read = readTemplateData(key, root, { document: deps.dataDocument });
  return deps.dataSettings ? read.pipe(withSettings(deps.dataSettings)) : read;
};

export interface PreviewRenderResult extends TemplateRenderResult {
  readonly parseElements?: CitationParse["Service"]["parseElements"];
  readonly sourcePath: string;
  readonly annotationSourcePath?: string;
  readonly citations: readonly PreviewCitation[];
  readonly annotationCitations: readonly PreviewCitation[];
}

export function retainPreviewOutputs(
  kept: PreviewRenderResult,
  result: PreviewRenderResult,
): PreviewRenderResult {
  const retained = retainOutputs(kept, result);
  if (retained === result) return result;
  const note =
    result.creationBody === null && kept.creationBody !== null ? kept : result;
  const annotation =
    result.annotation === null && kept.annotation !== null ? kept : result;
  return {
    ...retained,
    sourcePath: note.sourcePath,
    citations: note.citations,
    parseElements: note.parseElements ?? annotation.parseElements,
    annotationSourcePath:
      annotation.annotationSourcePath ?? annotation.sourcePath,
    annotationCitations: annotation.annotationCitations,
  };
}

export function previewResult(
  result: TemplateRenderResult,
): PreviewRenderResult {
  return { sourcePath: "", citations: [], annotationCitations: [], ...result };
}

const renderPreviewTemplateEffect = Effect.fn("NotePreview.render")(function* (
  deps: PreviewRenderDeps,
  request: RenderRequest,
) {
  const environment: RenderEnvironment = {
    app: deps.app,
    ...(yield* renderEnvironment),
  };
  if (request.partial)
    return yield* renderPreviewPartial(environment, request, request.partial);
  return yield* request.citation
    ? renderPreviewCitation(environment, request)
    : renderPreviewProfileEffect(environment, request);
});

export function makePreviewRenderer(deps: PreviewRenderDeps) {
  return {
    render: (
      request: RenderRequest,
    ): Effect.Effect<PreviewRenderResult, TemplateFailure, ViewServices> =>
      renderPreviewTemplateEffect(deps, request),
    partial: (
      request: RenderRequest,
      partial: PartialPreviewSelection,
    ): Effect.Effect<string, PreviewPartialFailure, ViewServices> =>
      Effect.gen(function* () {
        const environment: RenderEnvironment = {
          app: deps.app,
          ...(yield* renderEnvironment),
        };
        return yield* renderRegisteredPartialEffect(
          environment,
          request,
          partial,
        );
      }),
  };
}

const renderPreviewPartial = Effect.fn("NotePreview.renderPreviewPartial")(
  function* (
    deps: RenderEnvironment,
    request: RenderRequest,
    selection: PartialPreviewSelection,
  ): Effect.fn.Return<PreviewRenderResult, never, ViewServices> {
    const identity = renderIdentity(request);
    return yield* Effect.gen(function* (): Effect.fn.Return<
      PreviewRenderResult,
      PreviewPartialFailure,
      ViewServices
    > {
      const data = yield* partialRootData(deps, request, selection);
      if (data.kind !== "data") {
        return previewResult(
          failedRender(identity, {
            code: "render-error",
            message: data.message,
            part: "render",
          }),
        );
      }
      const partial = deps.templates.renderPartialSource(
        request.source,
        data.data,
        { name: selection.name },
      );
      return {
        ...previewResult(emptyRender(identity)),
        partial,
        diagnostics: fileDiagnostics(data, "render").map((diagnostic) => ({
          ...diagnostic,
          params: { name: selection.name },
        })),
      };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          const error = Cause.squash(cause);
          return previewResult(
            failedRender(
              identity,
              renderFault(error, "render", callerSource(deps, request.source)),
            ),
          );
        }),
      ),
    );
  },
);

const renderRegisteredPartialEffect = Effect.fn(
  "NotePreview.renderRegisteredPartial",
)(function* (
  deps: RenderEnvironment,
  request: RenderRequest,
  selection: PartialPreviewSelection,
): Effect.fn.Return<string, PreviewPartialFailure, ViewServices> {
  const data = yield* partialRootData(deps, request, selection);
  if (data.kind !== "data")
    return yield* PreviewDataUnavailable.make({ message: data.message });
  return deps.templates.render(selection.name, data.data);
});

type PartialRootData =
  | Extract<TemplateDataLoadResult, { kind: "data" }>
  | { kind: "unavailable"; message: string };

const partialRootData = Effect.fn("NotePreview.partialRootData")(function* (
  deps: RenderEnvironment,
  request: RenderRequest,
  selection: PartialPreviewSelection,
): Effect.fn.Return<PartialRootData, PreviewPartialFailure, ViewServices> {
  const settings = deps.settings;
  const chosen =
    selection.profile === null
      ? undefined
      : yield* (yield* Profile).resolveProfile(selection.profile as ProfileId);
  const draft = chosen ? null : draftProfile(deps, request.source);
  const profile =
    chosen ??
    (draft
      ? bindUnvalidatedDraftProfile(settings, draft.manifest)
      : bindProfile(settings, { selector: DEFAULT_PROFILE }));
  const document = draft ?? (yield* resolveProfileDocument(profile));
  return yield* partialContextData(
    {
      ...deps,
      dataSettings: profile.settings,
      dataDocument: document ?? undefined,
    },
    request,
    selection.context,
  );
});

function draftProfile(
  deps: RenderEnvironment,
  source: string,
): ResolvedLiteratureNoteTemplate | null {
  try {
    const document = deps.templates.prepareLiteratureNoteTemplateSource(source);
    return document.manifest.id ? document : null;
  } catch {
    return null;
  }
}

const partialContextData = Effect.fn("NotePreview.partialContextData")(
  function* (
    deps: RenderEnvironment,
    request: RenderRequest,
    context: PartialContext,
  ): Effect.fn.Return<PartialRootData, TemplateDataError, ViewServices> {
    const sample = request.snapshot.provenance.kind === "sample";
    if (context === "citation") return yield* citationRootData(deps, request);
    if (context === "annotation") {
      const example = request.annotation;
      if (!example) {
        return {
          kind: "unavailable",
          message: m.workbench_preview_choose_annotation(),
        };
      }
      const key = example.root.indexedKey;
      const live =
        typeof key === "string" &&
        !sample &&
        !SAMPLE_ANNOTATIONS.some(({ id }) => id === example.id)
          ? yield* loadTemplateData(deps, key, "annotation")
          : null;
      if (live?.kind === "data") return live;
      const restoredData: object = restoreTemplateData(
        example.root,
        example.descriptors,
      );
      const restored = restoredData as AnnotationTemplateContext;
      return {
        kind: "data",
        data: withAnnotationCitation(restored, () =>
          renderAnnotationCitation(
            restored.parentItem,
            restored.pageLabel,
            deps.templates,
          ),
        ),
      };
    }
    if (sample) {
      return {
        kind: "data",
        data: restoreTemplateData(
          request.snapshot.roots.note,
          request.snapshot.descriptors.note,
        ),
      };
    }
    const note = yield* loadTemplateData(
      deps,
      request.snapshot.item.indexedKey,
      "note",
    );
    return note.kind === "data"
      ? note
      : { kind: "unavailable", message: m.workbench_example_missing_item() };
  },
);

const renderPreviewCitation = Effect.fn("NotePreview.renderPreviewCitation")(
  function* (
    deps: RenderEnvironment,
    request: RenderRequest,
  ): Effect.fn.Return<PreviewRenderResult, never, ViewServices> {
    const identity = renderIdentity(request);
    return yield* Effect.gen(function* (): Effect.fn.Return<
      PreviewRenderResult,
      TemplateDataError | PreviewDataUnavailable,
      ViewServices
    > {
      const data = yield* citationRootData(deps, request);
      if (data.kind !== "data")
        return yield* PreviewDataUnavailable.make({ message: data.message });
      return {
        ...previewResult(emptyRender(identity)),
        citation: deps.templates.renderCitationSource(
          request.source,
          data.data,
        ),
      };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          const error = Cause.squash(cause);
          return previewResult(
            failedRender(
              identity,
              renderFault(error, "render", callerSource(deps, request.source)),
            ),
          );
        }),
      ),
    );
  },
);

const citationRootData = Effect.fn("NotePreview.citationRootData")(function* (
  deps: RenderEnvironment,
  request: RenderRequest,
): Effect.fn.Return<
  | { kind: "data"; data: CitationTemplateData }
  | { kind: "unavailable"; message: string },
  TemplateDataError,
  ViewServices
> {
  const selection = request.citation;
  const variant = selection?.variant ?? DEFAULT_CITATION_VARIANT;
  if (selection?.example)
    return {
      kind: "data",
      data: citationExampleData(selection.example, variant),
    };
  if (request.snapshot.provenance.kind === "sample")
    return {
      kind: "data",
      data: sampleItemCitation(request.snapshot, variant),
    };
  const loaded = yield* readCitationData(
    { key: request.snapshot.item.indexedKey },
    variant,
  );
  return loaded.kind === "data"
    ? { kind: "data", data: loaded.data }
    : { kind: "unavailable", message: m.workbench_example_missing_item() };
});

const renderPreviewProfileEffect = Effect.fn(
  "NotePreview.renderPreviewProfile",
)(function* (
  deps: RenderEnvironment,
  request: RenderRequest,
): Effect.fn.Return<PreviewRenderResult, never, ViewServices> {
  const identity = renderIdentity(request);
  let sourcePath = "";
  let noteName: string | null = null;
  let noteNameFailure: RenderDiagnostic | null = null;
  return yield* Effect.gen(function* (): Effect.fn.Return<
    PreviewRenderResult,
    | Effect.Error<ReturnType<typeof renderDraftCitations>>
    | TemplateDataError
    | PreviewDataUnavailable
    | VaultError,
    ViewServices
  > {
    const indexedKey = request.snapshot.item.indexedKey;
    const sample = request.snapshot.provenance.kind === "sample";
    const noteIndex = yield* NoteIndex;
    if (!sample) yield* noteIndex.whenIndexed;
    const existing = sample
      ? null
      : ((yield* noteIndex.getNotesByItemKey(indexedKey))[0] ?? null);
    sourcePath = existing?.path ?? "";
    const document = deps.templates.prepareLiteratureNoteTemplateSource(
      request.source,
    );
    const settings = deps.settings;
    const manifest = document.manifest;
    const profile = bindUnvalidatedDraftProfile(settings, manifest);
    const dataDeps = { ...deps, dataSettings: profile.settings };
    const updating = request.mode === "update";
    const restoreRoot = (root: "note" | "filename"): object =>
      restoreTemplateData(
        request.snapshot.roots[root],
        request.snapshot.descriptors[root],
      );
    const itemUnavailable = PreviewDataUnavailable.make({
      message: "The selected Zotero item is unavailable.",
    });
    const filename = sample
      ? ({ kind: "data", data: restoreRoot("filename") } as const)
      : yield* loadTemplateData(dataDeps, indexedKey, "filename");
    if (filename.kind !== "data") return yield* itemUnavailable;
    const composeDeps = { template: deps.templates };
    const diagnostics: RenderDiagnostic[] = [];
    const filenameResult = yield* Effect.exit(
      Effect.sync(() =>
        replaceSuffixMarkers(document.renderFilename(filename.data), () => ""),
      ),
    );
    if (Exit.isSuccess(filenameResult)) noteName = filenameResult.value;
    else {
      noteNameFailure = filenameErrorDiagnostic(
        Cause.squash(filenameResult.cause),
        callerSource(deps, request.source),
      );
      diagnostics.push(noteNameFailure);
    }
    const note = sample
      ? ({
          kind: "data",
          buildContext: () => restoreRoot("note") as NoteTemplateContext,
        } as const)
      : yield* readNoteContext(indexedKey, {
          newNotePath: plannedNotePath(profile, noteName),
          document,
        }).pipe(withSettings(profile.settings));
    if (note.kind !== "data") return yield* itemUnavailable;
    const { buildContext } = note;
    const context = buildContext();
    const onConflict: FrontmatterMergeConflictHandler = (key, detail) =>
      diagnostics.push({
        code: "property-append-conflict",
        part: "properties",
        position: detail.position,
        params: { key },
      });
    const nowResult = yield* DateTime.now;
    const now = toInstant(nowResult);
    const composed = updating
      ? prepareLiteratureNote({ context, document, now })
      : composeLiteratureNote(composeDeps, {
          context,
          itemKey: indexedKey,
          profile,
          document,
          onConflict,
          now,
        });
    const { prepared } = composed;
    const properties: TemplateRenderResult["properties"][number][] = [];
    if (prepared.kind === "document")
      properties.push(...structuredClone(previewPropertyRows(prepared.fields)));
    if (composed.outcome === "refused")
      for (const error of composed.evaluation.errors)
        diagnostics.push(
          propertyErrorDiagnostic(
            error,
            manifest.frontmatter?.[error.position - 1],
          ),
        );
    manifest.frontmatter?.forEach((entry, index) => {
      if ("js" in entry && !deps.templates.javascriptTemplatesEnabled)
        diagnostics.push({
          code: "javascript-templates-off",
          ...(entry.key === undefined ? {} : { params: { key: entry.key } }),
          message: m.template_inert_profile(),
          part: "properties",
          position: index + 1,
        });
    });
    const file = sourcePath
      ? yield* (yield* Vault).getFileByPath(sourcePath)
      : null;
    const original = updating && file ? yield* readLiveText(file) : null;
    let frontmatterBlock: string;
    if (composed.outcome === "composed") {
      ({ frontmatterBlock } = composed);
    } else {
      const written = previewBaseline(original).frontmatter;
      applyComposedFrontmatter(composeDeps, written, {
        context,
        itemKey: indexedKey,
        profile,
        prepared,
        onConflict,
      });
      frontmatterBlock = stringifyYaml(written);
    }
    const frontmatter = parseYaml(frontmatterBlock) as Record<string, unknown>;
    const initialBody =
      previewBaseline(original).body ??
      (composed.outcome === "composed"
        ? composed.body
        : document.renderForCreate(updating ? buildContext() : context));
    const updated = updating
      ? previewUpdatedBody(initialBody, document, context)
      : null;
    const shownFileDiagnostics =
      "files" in note ? fileDiagnostics(note, "render") : [];
    const { body, managed } = updated ?? {
      body: initialBody,
      managed: document.renderForUpdate(buildContext()),
    };
    let annotation: string | null = null;
    let annotationCitation: string | null = null;
    const selectedAnnotation = request.annotation;
    if (selectedAnnotation) {
      yield* Effect.gen(function* () {
        const key = selectedAnnotation.root.indexedKey;
        const live =
          typeof key === "string" &&
          !sample &&
          !SAMPLE_ANNOTATIONS.some(({ id }) => id === selectedAnnotation.id)
            ? yield* loadTemplateData(dataDeps, key, "annotation")
            : null;
        const restoredData: object = restoreTemplateData(
          selectedAnnotation.root,
          selectedAnnotation.descriptors,
        );
        const restored = restoredData as AnnotationTemplateContext;
        const root =
          live?.kind === "data"
            ? live.data
            : withAnnotationCitation(restored, () =>
                renderAnnotationCitation(
                  restored.parentItem,
                  restored.pageLabel,
                  deps.templates,
                ),
              );
        annotation = document.renderAnnotation(root);
        if (live?.kind === "data")
          diagnostics.push(...fileDiagnostics(live, "annotation"));
        annotationCitation =
          "citation" in root && typeof root.citation === "string"
            ? root.citation
            : null;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            const error = Cause.squash(cause);
            diagnostics.push(
              renderFault(
                error,
                "annotation",
                callerSource(deps, request.source),
              ),
            );
          }),
        ),
      );
    }
    diagnostics.push(...shownFileDiagnostics);
    const declaredLanguage = frontmatter[FIELD_DOCUMENT_LANGUAGE];
    const locale =
      typeof declaredLanguage === "string" ? declaredLanguage.trim() : "";
    const invalidLanguage =
      declaredLanguage !== undefined && !isLanguageTag(locale);
    if (invalidLanguage)
      diagnostics.push({
        code: "citation-style-error",
        part: "render",
        message: m.references_document_language_failed_title(),
      });
    const presentation = {
      sourcePath,
      locale:
        declaredLanguage === undefined
          ? (yield* (yield* BibliographyRender).state).vaultPresentation.locale
          : locale,
      styleId: profile.bindings["citation.references-style"],
      wikilinks: settings["citation.wikilink-citations"],
    };
    const noteCitations =
      invalidLanguage || sample
        ? { citations: [], diagnostics: [] }
        : yield* renderDraftCitations({
            ...presentation,
            markdown: body,
          });
    const annotationCitations =
      invalidLanguage ||
      sample ||
      SAMPLE_ANNOTATIONS.some(({ id }) => id === request.annotation?.id)
        ? { citations: [], diagnostics: [] }
        : yield* renderDraftCitations({
            ...presentation,
            markdown: annotation ?? "",
          });
    const parser = yield* CitationParse;
    diagnostics.push(
      ...noteCitations.diagnostics,
      ...annotationCitations.diagnostics,
    );
    return {
      ...identity,
      sourcePath,
      citations: noteCitations.citations,
      parseElements: (inputs) => parser.parseElements(inputs),
      annotationCitations: annotationCitations.citations,
      filename: noteName,
      notePath: resolveNoteRelPath(noteName),
      properties,
      fold: Object.entries(frontmatter).map(([key, value]) => ({
        key,
        value,
        missing: false,
        position: properties.find((entry) => entry.key === key)?.position ?? 0,
      })),
      frontmatterBlock,
      creationBody: body,
      managedRegion: managed,
      annotation,
      annotationCitation,
      citation: null,
      partial: null,
      diagnostics,
    };
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        const error = Cause.squash(cause);
        const failure = failedRender(
          identity,
          renderFault(error, "render", callerSource(deps, request.source)),
        );
        return {
          ...failure,
          filename: noteName,
          notePath: resolveNoteRelPath(noteName),
          diagnostics: [
            ...(noteNameFailure ? [noteNameFailure] : []),
            ...failure.diagnostics,
          ],
          sourcePath,
          citations: [],
          annotationCitations: [],
        };
      }),
    ),
  );
});

function fileDiagnostics(
  loaded: Pick<Extract<TemplateDataLoadResult, { kind: "data" }>, "files">,
  part: RenderDiagnostic["part"],
): RenderDiagnostic[] {
  return previewFileDiagnostics(loaded.files).map((diagnostic) => ({
    ...diagnostic,
    part,
  }));
}

interface FaultCaller extends RenderCallerSource {
  readonly annotationStart?: number;
}

function renderFault(
  error: unknown,
  part: RenderDiagnostic["part"],
  caller: FaultCaller,
): RenderDiagnostic {
  const evidence = engineEvidence(error, caller);
  const diagnostic = renderFailureDiagnosticWithCallSite(error, caller);
  const { callSite, sourceSite = callSite } = diagnostic;
  const inAnnotationSection =
    diagnostic.engine?.template === "annotation" ||
    (sourceSite !== undefined &&
      caller.annotationStart !== undefined &&
      sourceSite.from >= caller.annotationStart);
  return {
    ...diagnostic,
    ...(callSite && {
      callIdentity: caller.source.slice(callSite.from, callSite.to),
    }),
    evidence,
    part: inAnnotationSection ? "annotation" : part,
  };
}

function callerSource(deps: RenderEnvironment, source: string): FaultCaller {
  try {
    const { manifest } =
      deps.templates.prepareLiteratureNoteTemplateSource(source);
    return {
      source,
      language: manifest.language ?? "liquid",
      profileId: manifest.id,
      annotationStart:
        parseLiteratureNoteTemplate(source).annotationSection.start,
    };
  } catch {
    // Plain templates declare their language independently of a Profile.
  }
  try {
    return {
      source,
      language:
        parsePlainTemplateDocument(source).manifest.language ?? "liquid",
    };
  } catch {
    return { source, language: "liquid" };
  }
}
