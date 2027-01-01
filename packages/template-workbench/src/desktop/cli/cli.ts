import type { WorkbenchIdentity } from "#worker/cli/workbench-identity.ts";
import { Effect, Result, Schema } from "effect";

import type { CitationVariant, ContractRoot } from "@zotlit/db";
import {
  ContractMetadataError,
  serializeTemplateData,
} from "@zotlit/db/template-data";
import { InertTemplateError } from "@zotlit/notes/core/template/errors.ts";
import type { ResolvedLiteratureNoteProfileBindings } from "@zotlit/notes/obsidian/profile/bindings.ts";
import type {
  ProfileDiagnostic,
  ProfileOperationError,
} from "@zotlit/notes/obsidian/profile/service.ts";
import type {
  CitationDataLoadResult,
  CitationSelector,
  TemplateDataError,
  TemplateDataLoadResult,
} from "@zotlit/notes/obsidian/template/data.ts";
import type {
  LiteratureNoteTemplateStatus,
  ResolvedLiteratureNoteTemplate,
  SettleOutcome,
  Template,
  TemplateFailure,
} from "@zotlit/notes/obsidian/template/service.ts";
import type { CliCommandHandler } from "@zotlit/obsidian-kit/cli-command.ts";
import {
  DEFAULT_PROFILE,
  parseProfileSelector,
} from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { catchRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import type { CliRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { LiteratureNoteTemplateError } from "@zotlit/templates/facade";

import type { CheckSourceThrew } from "./check-plain-document.ts";
import { attempt, thrown } from "./check-plain-document.ts";
import type {
  Diagnostic,
  DiagnosticCode,
  LiteratureNoteDocumentRow,
  LiteratureNoteProfileRow,
  WorkbenchCommand,
} from "./envelope.ts";
import {
  dataLoadDiagnostic,
  diagnostic,
  envelope,
  faultDiagnostic,
  initFailedDiagnostic,
  notSettledDiagnostic,
  rejectionDiagnostic,
  templateFaultDiagnostic,
} from "./envelope.ts";
import { renderGuide } from "./guide.ts";
import { INSPECT_DIAGNOSTICS } from "./inspect-contract.ts";
import type { InspectionNote } from "./inspect.ts";
import type { Targeted } from "./request.ts";
import {
  parseDataRequest,
  parseDocumentRenderRequest,
  parseGuideRequest,
  parseStatusRequest,
  targetMismatch,
} from "./request.ts";

import { discoverTemplateData } from "#core/cli/discovery.ts";

export const TEMPLATE_STATUS_COMMAND =
  "zotlit:template-status" as const satisfies WorkbenchCommand;
export const TEMPLATE_DATA_COMMAND =
  "zotlit:template-data" as const satisfies WorkbenchCommand;
export const TEMPLATE_SCHEMA_COMMAND =
  "zotlit:template-schema" as const satisfies WorkbenchCommand;
export const TEMPLATE_RENDER_COMMAND =
  "zotlit:template-render" as const satisfies WorkbenchCommand;
export const TEMPLATE_DOCUMENT_RENDER_COMMAND =
  "zotlit:template-document-render" as const satisfies WorkbenchCommand;
export const TEMPLATE_GUIDE_COMMAND =
  "zotlit:template-guide" as const satisfies WorkbenchCommand;
export const TEMPLATE_SOURCE_COMMAND =
  "zotlit:template-source" as const satisfies WorkbenchCommand;
export const FRONTMATTER_STATUS_COMMAND =
  "zotlit:frontmatter-status" as const satisfies WorkbenchCommand;
export const FRONTMATTER_EVAL_COMMAND =
  "zotlit:frontmatter-eval" as const satisfies WorkbenchCommand;
export const FRONTMATTER_SET_COMMAND =
  "zotlit:frontmatter-set" as const satisfies WorkbenchCommand;
export const FRONTMATTER_REMOVE_COMMAND =
  "zotlit:frontmatter-remove" as const satisfies WorkbenchCommand;
export const FRONTMATTER_REORDER_COMMAND =
  "zotlit:frontmatter-reorder" as const satisfies WorkbenchCommand;

const DEFAULT_SETTLE_TIMEOUT_MS = 5_000;

interface TemplateWorkbenchDeps {
  pluginVersion: string;
  getIdentity: Effect.Effect<WorkbenchIdentity>;
  selectNote: (
    name: string,
  ) => Effect.Effect<InspectionNote, ProfileOperationError>;
  loadData: (
    indexedKey: string,
    root: ContractRoot,
    options?: { note?: string },
  ) => Effect.Effect<TemplateDataLoadResult, TemplateDataError>;
  loadCitation: (
    selector: CitationSelector,
    variant: CitationVariant,
  ) => Effect.Effect<CitationDataLoadResult, TemplateDataError>;
  settleTimeoutMs?: number;
  templates: Pick<
    Template["Service"],
    | "javascriptTemplatesEnabled"
    | "compileErrors"
    | "getTemplateFileStatuses"
    | "waitUntilSettled"
  >;
  literatureNotes?: {
    readProfiles: Effect.Effect<
      {
        defaultProfile:
          | {
              readonly document?: string;
              readonly bindings?: ResolvedLiteratureNoteProfileBindings;
            }
          | undefined;
        diagnostics?: readonly ProfileDiagnostic[];
        profiles: readonly {
          readonly id: string;
          readonly label: string;
          readonly document?: string;
          readonly bindings?: ResolvedLiteratureNoteProfileBindings;
        }[];
      },
      ProfileOperationError
    >;
    getDocumentStatuses: Effect.Effect<
      readonly LiteratureNoteTemplateStatus[],
      TemplateFailure
    >;
    getDocument: (
      reference: string,
    ) => Effect.Effect<
      | Pick<
          ResolvedLiteratureNoteTemplate,
          "renderForCreate" | "renderForUpdate"
        >
      | undefined,
      TemplateFailure
    >;
    renderSource: (
      source: string,
      data: object,
    ) => Effect.Effect<
      { create: string; update: string | null },
      TemplateFailure
    >;
  };
}

export function createTemplateWorkbenchHandlers(deps: TemplateWorkbenchDeps) {
  const settleTimeoutMs = deps.settleTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;

  const settleDiagnostic = (
    outcome: Exclude<SettleOutcome, "settled">,
  ): Diagnostic =>
    outcome === "timeout"
      ? notSettledDiagnostic(settleTimeoutMs)
      : initFailedDiagnostic();

  const getIdentity = () => deps.getIdentity;
  const waitUntilSettled = () =>
    deps.templates.waitUntilSettled(settleTimeoutMs);

  const gated = <T extends object, E>(
    { command, span }: { command: WorkbenchCommand; span: string },
    parse: (params: CliInput) => Effect.Effect<Targeted<T>, CliRejection>,
    run: (request: T, identity: WorkbenchIdentity) => Effect.Effect<string, E>,
  ) =>
    Effect.fn(span)(function* (params: CliInput) {
      const { request, expectSource } = yield* parse(params);

      const identity = yield* getIdentity();
      const mismatch = targetMismatch(expectSource, identity);
      if (mismatch) {
        return envelope(command, {
          ok: false,
          request,
          identity,
          diagnostic: mismatch,
        });
      }

      const outcome = yield* waitUntilSettled();
      if (outcome !== "settled") {
        return envelope(command, {
          ok: false,
          request,
          identity,
          diagnostic: settleDiagnostic(outcome),
        });
      }
      return yield* run(request, identity);
    }, answerRejection(command));

  return {
    [TEMPLATE_STATUS_COMMAND]: Effect.fn("TemplateWorkbenchCli.status")(
      function* (params: CliInput) {
        yield* parseStatusRequest(params);

        const outcome = yield* waitUntilSettled();
        if (outcome !== "settled") {
          return envelope(TEMPLATE_STATUS_COMMAND, {
            ok: false,
            diagnostic: settleDiagnostic(outcome),
          });
        }

        return envelope(TEMPLATE_STATUS_COMMAND, {
          ok: true,
          pluginVersion: deps.pluginVersion,
          identity: yield* getIdentity(),
          javascriptTemplatesEnabled:
            yield* deps.templates.javascriptTemplatesEnabled,
          templates: yield* deps.templates.getTemplateFileStatuses,
          ...(deps.literatureNotes
            ? yield* literatureNoteAuthoringState(deps.literatureNotes)
            : {}),
        });
      },
      answerRejection(TEMPLATE_STATUS_COMMAND),
    ),

    [TEMPLATE_DATA_COMMAND]: gated(
      { command: TEMPLATE_DATA_COMMAND, span: "TemplateWorkbenchCli.data" },
      parseDataRequest,
      (request, identity) =>
        Effect.gen(function* () {
          let selector: CitationSelector;
          let noteContext: { note: string; profile: string } | undefined;
          if ("note" in request) {
            const note = request.note;
            const selected = yield* deps.selectNote(note);
            if (selected.error) {
              const problem = INSPECT_DIAGNOSTICS[selected.error];
              return envelope(TEMPLATE_DATA_COMMAND, {
                ok: false,
                request,
                identity,
                diagnostic: diagnostic(
                  "INVALID_SELECTOR",
                  `${problem.message} ${problem.hint}`,
                  { parameter: "note" },
                ),
              });
            }
            selector = { key: selected.note.key };
            noteContext = {
              note: selected.note.path,
              profile: selected.profile,
            };
          } else {
            selector =
              "example" in request
                ? { example: request.example }
                : { key: request.key };
          }
          const echoed = {
            request,
            identity,
            selection: {
              ...selector,
              root: request.root,
              ...noteContext,
            },
          };
          const result = yield* loadFailure<
            CitationDataLoadResult | TemplateDataLoadResult
          >(
            "example" in selector || request.root === "citation"
              ? deps.loadCitation(selector, "main")
              : deps.loadData(
                  selector.key,
                  request.root,
                  noteContext ? { note: noteContext.note } : undefined,
                ),
          );
          if (result.kind !== "data") {
            return envelope(TEMPLATE_DATA_COMMAND, {
              ok: false,
              ...echoed,
              diagnostic: dataLoadDiagnostic(result, selectedObject(selector)),
            });
          }

          const read = yield* Effect.result(
            attempt(() =>
              request.full
                ? {
                    full: true as const,
                    data: serializeTemplateData(result.data, request.root),
                  }
                : {
                    full: false as const,
                    discovery: discoverTemplateData(
                      result.data,
                      request.root,
                      request,
                    ),
                  },
            ),
          );
          if (Result.isFailure(read)) {
            const error = read.failure.cause;
            if (error instanceof ContractMetadataError) {
              yield* Effect.logError(
                "Template data contract metadata is missing",
              ).pipe(
                Effect.annotateLogs({
                  error,
                  command: TEMPLATE_DATA_COMMAND,
                  selected: selectedObject(selector),
                  root: request.root,
                }),
                withLogCategory("template-workbench"),
              );
              return yield* cannotFail(
                "Template data holds only the fields that the generated contract describes",
                error,
              );
            }
            return envelope(TEMPLATE_DATA_COMMAND, {
              ok: false,
              ...echoed,
              diagnostic: templateFaultDiagnostic(error, {
                template: null,
                compileErrors: yield* deps.templates.compileErrors,
              }),
            });
          }
          if (!read.success.full) {
            const discovery = read.success.discovery;
            if ("error" in discovery)
              return envelope(TEMPLATE_DATA_COMMAND, {
                ok: false,
                ...echoed,
                diagnostic: diagnostic("INVALID_SELECTOR", discovery.error!, {
                  parameter: "path",
                }),
              });
            return envelope(TEMPLATE_DATA_COMMAND, {
              ok: true,
              ...echoed,
              discovery,
            });
          }

          return envelope(TEMPLATE_DATA_COMMAND, {
            ok: true,
            ...echoed,
            zt: read.success.data,
          });
        }),
    ),

    [TEMPLATE_DOCUMENT_RENDER_COMMAND]: gated(
      {
        command: TEMPLATE_DOCUMENT_RENDER_COMMAND,
        span: "TemplateWorkbenchCli.documentRender",
      },
      parseDocumentRenderRequest,
      (request, identity) =>
        Effect.gen(function* () {
          const echoed = { request, identity };
          const literatureNotes = deps.literatureNotes;
          if (!literatureNotes) {
            return envelope(TEMPLATE_DOCUMENT_RENDER_COMMAND, {
              ok: false,
              ...echoed,
              diagnostic: diagnostic(
                "DOCUMENT_INVALID",
                "Literature Note document rendering is unavailable.",
              ),
            });
          }

          let render: (data: object) => Effect.Effect<
            {
              create: string;
              update: string | null;
            },
            TemplateFailure | CheckSourceThrew
          >;
          let document: { name: string; source?: string };
          if ("source" in request) {
            document = { name: "source", source: request.source };
            render = (data) =>
              literatureNotes.renderSource(request.source, data);
          } else {
            const reference =
              "document" in request
                ? request.document
                : yield* profileDocumentReference(
                    literatureNotes,
                    request.profile,
                  );
            if (typeof reference !== "string") {
              return envelope(TEMPLATE_DOCUMENT_RENDER_COMMAND, {
                ok: false,
                ...echoed,
                diagnostic: reference,
              });
            }
            document = { name: reference };
            const lookup = yield* Effect.result(
              literatureNotes.getDocument(reference),
            );
            if (Result.isFailure(lookup)) {
              return envelope(TEMPLATE_DOCUMENT_RENDER_COMMAND, {
                ok: false,
                ...echoed,
                diagnostic: literatureNoteDocumentDiagnostic(
                  thrown(lookup.failure),
                  document,
                ),
              });
            }
            const resolved = lookup.success;
            if (!resolved) {
              return envelope(TEMPLATE_DOCUMENT_RENDER_COMMAND, {
                ok: false,
                ...echoed,
                diagnostic: documentNotFoundDiagnostic(reference),
              });
            }
            render = (data) =>
              attempt(() => ({
                create: resolved.renderForCreate(data),
                update: resolved.renderForUpdate(data),
              }));
          }

          const result = yield* loadFailure(deps.loadData(request.key, "note"));
          if (result.kind !== "data") {
            return envelope(TEMPLATE_DOCUMENT_RENDER_COMMAND, {
              ok: false,
              ...echoed,
              diagnostic: dataLoadDiagnostic(result, request.key),
            });
          }
          const rendered = yield* Effect.result(render(result.data));
          if (Result.isFailure(rendered)) {
            return envelope(TEMPLATE_DOCUMENT_RENDER_COMMAND, {
              ok: false,
              ...echoed,
              diagnostic: literatureNoteDocumentDiagnostic(
                thrown(rendered.failure),
                document,
              ),
            });
          }
          const refused = result.files?.refused();
          if (refused) {
            return envelope(TEMPLATE_DOCUMENT_RENDER_COMMAND, {
              ok: false,
              ...echoed,
              diagnostic: diagnostic("ZOTERO_FILES_REFUSED", refused.message),
            });
          }
          return envelope(TEMPLATE_DOCUMENT_RENDER_COMMAND, {
            ok: true,
            ...echoed,
            render: rendered.success,
          });
        }),
    ),

    [TEMPLATE_GUIDE_COMMAND]: (params: CliInput) =>
      parseGuideRequest(params).pipe(
        Effect.map((topic) => renderGuide(topic)),
        answerRejection(TEMPLATE_GUIDE_COMMAND),
      ),
  } satisfies Record<
    | typeof TEMPLATE_STATUS_COMMAND
    | typeof TEMPLATE_DATA_COMMAND
    | typeof TEMPLATE_DOCUMENT_RENDER_COMMAND
    | typeof TEMPLATE_GUIDE_COMMAND,
    CliCommandHandler
  >;
}

class TemplateDataLoadError extends Schema.TaggedError<
  TemplateDataLoadError,
  { readonly brand: unique symbol }
>()("TemplateDataLoadError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const loadFailure = <A>(load: Effect.Effect<A, TemplateDataError>) =>
  Effect.mapError(load, ({ cause }) =>
    TemplateDataLoadError.make({
      message:
        cause instanceof Error ? cause.message || cause.name : String(cause),
      cause,
    }),
  );

const answerRejection = (command: WorkbenchCommand) =>
  catchRejection((rejected) =>
    envelope(command, { ok: false, diagnostic: rejectionDiagnostic(rejected) }),
  );

const literatureNoteAuthoringState = Effect.fnUntraced(function* (
  literatureNotes: NonNullable<TemplateWorkbenchDeps["literatureNotes"]>,
): Effect.fn.Return<
  {
    profiles: readonly LiteratureNoteProfileRow[];
    documents: readonly LiteratureNoteDocumentRow[];
    profileDiagnostics: readonly ProfileDiagnostic[];
  },
  ProfileOperationError | TemplateFailure
> {
  const state = yield* literatureNotes.readProfiles;
  const profiles: LiteratureNoteProfileRow[] = [
    ...(state.defaultProfile
      ? [
          {
            id: DEFAULT_PROFILE,
            label: "Default",
            document: state.defaultProfile.document ?? null,
            bindings: state.defaultProfile.bindings,
          } satisfies LiteratureNoteProfileRow,
        ]
      : []),
    ...state.profiles.map((profile) => ({
      id: profile.id as ProfileId,
      label: profile.label,
      document: profile.document ?? null,
      bindings: profile.bindings,
    })),
  ];
  const documents = new Map<string, LiteratureNoteDocumentRow>();
  for (const status of yield* literatureNotes.getDocumentStatuses) {
    documents.set(
      status.reference,
      status.validation.state === "valid"
        ? {
            reference: status.reference,
            path: status.path,
            validation: status.validation,
          }
        : {
            reference: status.reference,
            path: status.path,
            validation: {
              state: "invalid",
              diagnostic: literatureNoteDocumentDiagnosticCode(
                status.validation.error,
                { name: status.path },
              ),
            },
          },
    );
  }
  for (const profile of profiles) {
    if (profile.document && !documents.has(profile.document)) {
      documents.set(profile.document, {
        reference: profile.document,
        path: null,
        validation: {
          state: "missing",
          diagnostic: documentNotFoundDiagnostic(profile.document),
        },
      });
    }
  }
  return {
    profiles,
    profileDiagnostics: state.diagnostics ?? [],
    documents: [...documents.values()].sort((a, b) =>
      a.reference.localeCompare(b.reference),
    ),
  };
});

const profileDocumentReference = Effect.fnUntraced(function* (
  literatureNotes: NonNullable<TemplateWorkbenchDeps["literatureNotes"]>,
  text: string,
): Effect.fn.Return<string | Diagnostic, ProfileOperationError> {
  const selector = parseProfileSelector(text);
  const state = yield* literatureNotes.readProfiles;
  const found =
    selector === undefined
      ? undefined
      : selector === DEFAULT_PROFILE
        ? state.defaultProfile
        : state.profiles.find((candidate) => candidate.id === selector);
  if (!found) {
    return diagnostic(
      "UNKNOWN_PROFILE_STAMP",
      `No Literature Note Profile has the stamped ID '${text}'.`,
    );
  }
  if (!found.document) {
    return diagnostic(
      "DOCUMENT_NOT_FOUND",
      `Profile '${text}' uses the built-in Literature Note Template and has no document reference.`,
    );
  }
  return found.document;
});

function documentNotFoundDiagnostic(reference: string): Diagnostic {
  return diagnostic(
    "DOCUMENT_NOT_FOUND",
    `Literature Note Template document '${reference}' was not found.`,
  );
}

function literatureNoteDocumentDiagnostic(
  error: unknown,
  document?: { name: string; source?: string },
): Diagnostic {
  if (Schema.is(InertTemplateError)(error)) {
    return diagnostic("ETA_OPT_IN_REQUIRED", error.message);
  }
  if (error instanceof LiteratureNoteTemplateError) {
    return literatureNoteDocumentDiagnosticCode(error, document);
  }
  return diagnostic(
    "DOCUMENT_INVALID",
    error instanceof Error ? error.message : String(error),
  );
}

const DOCUMENT_FAULT_CODES = {
  "duplicate-managed-block": "DUPLICATE_MANAGED_BLOCK",
  "missing-annotation-section": "MISSING_ANNOTATION_SECTION",
  "duplicate-annotation-section": "DUPLICATE_ANNOTATION_SECTION",
  "unknown-section-header": "UNKNOWN_SECTION_HEADER",
  "reserved-annotation-partial": "RESERVED_ANNOTATION_PARTIAL",
} as const satisfies Partial<Record<string, DiagnosticCode>>;

function literatureNoteDocumentDiagnosticCode(
  fault: {
    code: string;
    message: string;
    recovery?: string;
    offset?: number;
    manifestPath?: readonly (string | number)[];
  },
  document?: { name: string; source?: string },
): Diagnostic {
  const code =
    DOCUMENT_FAULT_CODES[fault.code as keyof typeof DOCUMENT_FAULT_CODES] ??
    "DOCUMENT_INVALID";
  const { offset } = fault;
  const span = offset === undefined ? undefined : { from: offset, to: offset };
  const source = document?.source;
  const value = faultDiagnostic(code, fault.message, {
    ...(fault.recovery === undefined ? {} : { hint: fault.recovery }),
    ...(fault.manifestPath !== undefined && fault.manifestPath.length > 0
      ? { path: manifestPathText(fault.manifestPath) }
      : {}),
    ...(span !== undefined && source !== undefined
      ? { at: { source, span, name: document!.name } }
      : {}),
  });
  return span === undefined || source !== undefined
    ? value
    : { ...value, location: { ...value.location, span } };
}

function manifestPathText(path: readonly (string | number)[]): string {
  return path
    .map((key, index) =>
      typeof key === "number" ? `[${key}]` : index === 0 ? key : `.${key}`,
    )
    .join("");
}

function selectedObject(
  request: { key: string } | { example: string },
): string {
  return "key" in request ? request.key : request.example;
}
