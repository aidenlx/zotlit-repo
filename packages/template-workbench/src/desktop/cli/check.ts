import type { RenderDiagnostic, PartialContext } from "#core/render/index.ts";
import type { ProfileCheck } from "#obsidian/cli/check-profile.ts";
import type { PlatformError } from "effect";
import { Clock, Effect, FileSystem, Result, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { CliFlag } from "obsidian";

import { renderDiagnostic } from "@zotlit/item-query";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import type { TemplateDataServices } from "@zotlit/notes/obsidian/template/data.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import {
  catchRejection,
  cliDefault,
  cliIndexedKey,
  cliLiterals,
  cliMap,
  cliMaybeEmpty,
  cliNotApplicable,
  cliOneOf,
  cliParams,
  cliRule,
  cliText,
  cliVariants,
  decodeCliParams,
  expectSourceParam,
  amendRejection,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";
import type {
  CliData,
  CliOutput,
  CliParamName,
  CliRejection,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";
import { instantClock } from "@zotlit/plugin-kernel/worker/effect-clock.ts";

import { selectCheckBaseline } from "./check-baseline.ts";
import {
  checkPlainDocument,
  parseInspected,
  RESERVED_PARTIAL_NAME,
} from "./check-plain-document.ts";
import {
  checkProfileDocument,
  INVALID_PROFILE_ID,
  PROFILE_ID_MISMATCH,
} from "./check-profile-document.ts";
import { CONTRACT_VERSION, rejectionDiagnostic } from "./envelope.ts";
import type {
  InspectDocument,
  InspectServices,
  SourceVersion,
} from "./inspect.ts";
import { createInspectHandler, sourceRevision } from "./inspect.ts";
import { TemplateDataRead } from "./template-data.ts";

import {
  choices,
  CITATION_EXAMPLE_NAMES,
  CITATION_VARIANT_NAMES,
  PARTIAL_CONTEXT_NAMES,
} from "#core/cli/vocabulary.ts";
import {
  captureRenderReport,
  renderIdentity,
  isCitationExampleId,
} from "#core/render/index.ts";
import {
  checkSucceeded,
  PROFILE_OUTPUTS,
} from "#obsidian/cli/check-profile.ts";

export const TEMPLATE_CHECK_COMMAND = "zotlit:template-check";
const RETAINED_ATTEMPTS = 32;
const ATTEMPT_LOOKUP_HELP =
  "Keep the same vault prefix. Use only attempt, output, and evidence for a retained lookup; omit expect-source and all input selectors. Example: zotlit:template-check attempt=<id> evidence=full output=all. The retained result carries the original source identity.";
export const checkFlags = {
  root: {
    value: choices(PARTIAL_CONTEXT_NAMES),
    description: "Shared Partial caller root; required for partial rendering",
  },
  example: {
    value: "<example-id>",
    description: "Built-in Citation example instead of key",
  },
  variant: {
    value: choices(CITATION_VARIANT_NAMES),
    description: "Citation Variant; defaults to main",
  },
  mode: {
    value: "<create|update>",
    description: "Operation to check; defaults to create",
  },
  note: {
    value: "<vault-path>",
    description: "Update baseline: select one matching Literature Note",
  },
  existing: {
    value: "<text>",
    description: "Update baseline: supplied note text, checked in memory",
  },
  profile: {
    value: "<id-or-label>",
    description:
      "Saved Profile or default; update follows the baseline stamp when omitted",
  },
  document: {
    value: "<path-or-reference>",
    description:
      "Profile, citation, or partial:<name>; also identifies a plain draft",
  },
  draft: {
    value: "<absolute-path>",
    description:
      "Read complete Profile source from a scratch file; profile asserts its identity",
  },
  key: {
    value: "<indexed-key>",
    description: "Real item to render; omit for structural validation only",
  },
  output: {
    value: `<${PROFILE_OUTPUTS.join(",")},citation,partial|all>`,
    description:
      "Comma-separated complete outputs to disclose; default compact",
  },
  attempt: {
    value: "<id>",
    description: `Read a retained attempt without rerunning it. ${ATTEMPT_LOOKUP_HELP}`,
  },
  evidence: {
    value: "full",
    description: "Include original engine reports from this attempt",
  },
  "expect-source": {
    value: "<source-id>",
    description:
      "Zotero source identity assertion for a new check; omit for retained attempt lookups",
  },
} satisfies Record<CheckParam, CliFlag>;
export const CHECK_GUIDE = `TEMPLATE CHECK

  obsidian ${TEMPLATE_CHECK_COMMAND} [profile=<id-or-label>] [key=<indexed-key>] [output=all]
  obsidian ${TEMPLATE_CHECK_COMMAND} draft=/absolute/path/draft.md [profile=<id-or-label>] [key=<indexed-key>]
  obsidian ${TEMPLATE_CHECK_COMMAND} attempt=<id> evidence=full [output=all]

  Checks saved Profile source and dependencies, then all operation components.
  draft reads a complete document from a scratch file, without installing or saving it.
  With profile, the draft ID must match that Profile. Without profile, its manifest
  supplies a standalone identity. Draft bindings inherit current Default settings.
  Saved source is the default. Editor source is selected explicitly by template-inspect;
  to check unsaved edits, write them to a scratch file and supply draft.
  Create mode renders a complete new note and reads no existing note as a baseline.
  When the item has a Literature Note, its first indexed note supplies zt.notePath,
  zt.noteLink, and the source path that resolves links and attachments.
  A second note of the same item is never read.
  Use mode=update key=<indexed-key> to read the item's real Literature Note.
  Multiple notes require note=<vault-path>. existing=<text> supplies a controlled
  in-memory baseline. An item without a note uses a labeled synthetic baseline.
  Update follows the baseline's Profile stamp; an explicit Profile or document
  previews a proposed change. Baseline path, revision, stamp, and selected Profile
  identify the inputs. Body and frontmatter outputs show the final update fold.
  Static bodies remain unchanged. Failed fields or invalid blocks refuse the operation.
  An update uses neither the file name template nor the standalone annotation text.
  If only those checks fail, together or separately, ok is false and operation.outcome is previewed.
  No check writes notes, changes Profiles, or imports attachments.
  Omit key for structural validation; rendering is explicitly not checked.
  Every response includes every component status. output changes disclosure only.
  Citation Templates use document=citation with key or example and variant=${CITATION_VARIANT_NAMES.join("|")}.
  Shared Partials use document=partial:<name> and root=${PARTIAL_CONTEXT_NAMES.join("|")}.
  Note and Annotation callers select key. Citation callers select key or example.
  Direct partial checks use the selected Profile's bindings, or Default. Partials
  called by a Profile draft use that draft's bindings. Supply document with draft
  to identify plain draft source, which stays uninstalled.
  An empty rendered string is a successful output. Any component failure fails the check.
  When body, an annotation or a partial renders, but prints a file or an image that this
  preview finds refused on this device, it fails with code zotero-files-refused. A file that
  a property prints counts for body. The answer still shows the text when output asks for it.
  For a new copy, the preview checks the destination without drawing or saving the image.
  A blocked destination (not-saved) fails the component. The component's warnings list
  names the pages the preview left unchecked with code excerpt-images-unchecked.
  With only this warning the component has status not-checked, ok is true, and
  operation.outcome for an update is previewed. A real write can still refuse an image
  it cannot draw (not-drawn) or save (not-saved).
  If the citation of an annotation also fails, that annotation gives only the error of
  its citation, without the file diagnostic or the text.
  A refused document identity is not a failed check, and the answer says which one it is.
  ${RESERVED_PARTIAL_NAME} is raised before the source is parsed and carries no checks; none ran.
  ${INVALID_PROFILE_ID} and ${PROFILE_ID_MISMATCH} are raised from parsing and carry the checks map with the failed check.
  Each run receives a new attempt ID. The last ${RETAINED_ATTEMPTS} attempts remain available until
  plugin reload. Reading an expired attempt reports ATTEMPT_NOT_FOUND.

RETAINED ATTEMPTS
  ${ATTEMPT_LOOKUP_HELP}

FLAGS
${Object.entries(checkFlags)
  .map(([name, flag]) => `  ${name}: ${flag.description}`)
  .join("\n")}`;

export interface InspectedAnswer {
  ok?: boolean;
  diagnostic?: FaultDiagnostic;
  document?: InspectDocument;
  input?: { revision: string; path: string | null; origin: string };
  freshness?: { state: string; versions: SourceVersion[] };
  [key: string]: unknown;
}

export interface InspectedSource extends InspectedAnswer {
  source?: string;
}

export interface CheckContext {
  readonly answer: Readonly<InspectedAnswer>;
  readonly source: string;
  readonly dataRevision: string;
  readonly language?: string;
  readonly documentPath?: string;
  readonly root: string;
  readonly partial: boolean;
  readonly profileSelector?: string;
  readonly itemKey: string;
  readonly baseline?: Extract<
    Effect.Success<ReturnType<typeof selectCheckBaseline>>,
    { ok: true }
  >;
  readonly selectedProfile?: { id: string; label: string };
}

export interface CheckDeps {
  pluginVersion: string;
  hostVersion: string;
}

export type CheckServices =
  | InspectServices
  | TemplateDataServices
  | FileSystem.FileSystem;

const draftReadMessage = (error: PlatformError.PlatformError): string =>
  error.cause instanceof Error
    ? error.cause.message
    : (error.reason.description ?? error.message);

type AttachReport = <
  T extends RenderDiagnostic & {
    annotation?: { key: string; revision?: string };
  },
>(
  context: CheckContext,
  diagnostic: T,
) => T & { report: ReturnType<typeof captureRenderReport> };

export interface CheckFault {
  ok: false;
  diagnostic: FaultDiagnostic;
  [field: string]: unknown;
}

export interface FaultDiagnostic {
  code: string;
  message?: string;
  hint: string;
  [field: string]: unknown;
}

export type CheckAnswerBody =
  | CheckFault
  | { diagnostic?: undefined; [field: string]: unknown };

export interface CheckOutcome {
  context: CheckContext;
  result: CheckAnswerBody;
}

export interface CheckBranch {
  params: CheckRequest;
  mode: "create" | "update";
  draft: { source: string; path: string } | undefined;
  inspect: ReturnType<typeof createInspectHandler>;
  inspectRequest: CliInput;
  inspected: InspectedSource;
  source: string;
  context: CheckContext;
  attachReport: AttachReport;
}

export interface ProfileCheckBranch extends CheckBranch {
  inspectedDocument: InspectDocument;
}

export interface PlainCheckBranch extends CheckBranch {
  root: string | undefined;
}

const INVALID_CHECK_REQUEST =
  "The request names an unknown flag, or a value this command does not accept.";
const INVALID_CHECK_HINT =
  "Use help zotlit:template-check for accepted selectors and disclosure flags, then run the check again.";

const selector = Schema.optionalKey(cliText(INVALID_CHECK_REQUEST));

const OUTPUT_NAMES: readonly string[] = [
  "all",
  ...PROFILE_OUTPUTS,
  "citation",
  "partial",
];

const ATTEMPT_LOOKUP_MESSAGE =
  "An attempt lookup takes only attempt, output, and evidence.";

const disclosure = {
  output: Schema.optionalKey(
    Schema.String.pipe(cliMap((names) => names.split(","))).check(
      Schema.makeFilter(
        (names: readonly string[]) =>
          names.every((name) => OUTPUT_NAMES.includes(name)) ||
          INVALID_CHECK_REQUEST,
      ),
    ),
  ),
  evidence: Schema.optionalKey(cliLiterals(["full"], INVALID_CHECK_REQUEST)),
};

const notInLookup = cliNotApplicable(ATTEMPT_LOOKUP_MESSAGE);

const LOOKUP_PARAMETERS = new Set(["attempt", ...Object.keys(disclosure)]);

function lookupHint(rejection: CliRejection, cliData: CliData): CliRejection {
  return cliData.attempt !== undefined &&
    rejection.issue !== undefined &&
    !LOOKUP_PARAMETERS.has(rejection.parameter)
    ? amendRejection(rejection, {
        hint: rejection.hint ?? ATTEMPT_LOOKUP_HELP,
      })
    : rejection;
}

const renderSelection = {
  root: Schema.optionalKey(
    cliLiterals(PARTIAL_CONTEXT_NAMES, INVALID_CHECK_REQUEST),
  ),
  example: Schema.optionalKey(
    cliLiterals(CITATION_EXAMPLE_NAMES, INVALID_CHECK_REQUEST),
  ),
  variant: Schema.optionalKey(
    cliLiterals(CITATION_VARIANT_NAMES, INVALID_CHECK_REQUEST),
  ),
};

const sourceSelection = {
  profile: selector,
  document: selector,
  draft: selector,
};

const indexedKey = cliText(INVALID_CHECK_REQUEST).check(
  cliIndexedKey(INVALID_CHECK_REQUEST),
);

const oneObject = cliOneOf<{ key?: string; example?: string }>(
  ["key", "example"],
  { many: INVALID_CHECK_REQUEST },
);

const notInCreate = cliNotApplicable(INVALID_CHECK_REQUEST);

const checkParams = cliVariants(
  ({ attempt, mode, note, existing }) =>
    attempt !== undefined
      ? "lookup"
      : mode === "update" || note !== undefined || existing !== undefined
        ? "update"
        : "create",
  {
    lookup: cliParams({
      attempt: cliText(INVALID_CHECK_REQUEST),
      root: notInLookup,
      example: notInLookup,
      variant: notInLookup,
      mode: notInLookup,
      note: notInLookup,
      existing: notInLookup,
      profile: notInLookup,
      document: notInLookup,
      draft: notInLookup,
      key: notInLookup,
      "expect-source": notInLookup,
      ...disclosure,
    }),
    create: cliParams({
      mode: cliDefault(
        cliLiterals(["create"], INVALID_CHECK_REQUEST),
        "create",
      ),
      note: notInCreate,
      existing: notInCreate,
      ...renderSelection,
      ...sourceSelection,
      key: Schema.optionalKey(indexedKey),
      ...disclosure,
      "expect-source": expectSourceParam,
    }).check(oneObject),
    update: cliParams(
      {
        mode: cliLiterals(["update"], INVALID_CHECK_REQUEST),
        note: selector,
        existing: cliMaybeEmpty(),
        ...renderSelection,
        ...sourceSelection,
        key: indexedKey,
        ...disclosure,
        "expect-source": expectSourceParam,
      },
      { mode: INVALID_CHECK_REQUEST, key: INVALID_CHECK_REQUEST },
    ).check(
      oneObject,
      cliRule(
        "existing",
        ({ note, existing }: { note?: string; existing?: string }) =>
          note === undefined || existing === undefined,
        INVALID_CHECK_REQUEST,
      ),
    ),
  },
);

function reported(diagnostic: FaultDiagnostic): FaultDiagnostic {
  if ("report" in diagnostic || typeof diagnostic.message !== "string")
    return diagnostic;
  return {
    ...diagnostic,
    ...renderDiagnostic({
      code: diagnostic.code,
      message: diagnostic.message,
      hint: diagnostic.hint,
    }),
  };
}

export type CheckRequest = CliOutput<typeof checkParams>;
type CheckParam = CliParamName<typeof checkParams>;

interface OutputAnnotation {
  check?: { diagnostics?: { evidence?: unknown; report?: unknown }[] };
}

const isOutputAnnotations = (
  value: unknown,
): value is readonly (OutputAnnotation | null | undefined)[] =>
  Array.isArray(value);

function writesUpdate(answer: {
  ok?: boolean;
  diagnostic?: unknown;
  checks?: Record<string, ProfileCheck>;
}): boolean {
  const { ok, diagnostic, checks } = answer;
  if (ok || diagnostic || !checks) return ok === true;
  return Object.entries(checks).every(
    ([name, check]) =>
      name === "annotations" || name === "filename" || checkSucceeded(check),
  );
}

export function createCheckHandler(deps: CheckDeps) {
  const attempts = new Map<string, object>();
  let sequence = 0;
  return Effect.fn("TemplateWorkbenchCli.check")(
    function* (cliData: CliInput) {
      const params = yield* decodeCliParams(cliData, checkParams, {
        command: "template-check",
        recover: lookupHint,
      });
      const output = params.output ?? [];
      const answer = (result: object) => {
        const copy = JSON.parse(JSON.stringify(result)) as {
          checks?: Record<string, ProfileCheck>;
          diagnostic?: { evidence?: unknown; report?: unknown };
        };
        if (params.evidence !== "full") {
          for (const check of Object.values(copy.checks ?? {})) {
            for (const diagnostic of check.diagnostics) {
              Reflect.deleteProperty(diagnostic, "evidence");
              Reflect.deleteProperty(diagnostic, "report");
            }
            if (isOutputAnnotations(check.output)) {
              for (const annotation of check.output) {
                if (annotation?.check?.diagnostics)
                  for (const diagnostic of annotation.check.diagnostics) {
                    delete diagnostic.evidence;
                    delete diagnostic.report;
                  }
              }
            }
          }
          if (copy.diagnostic) {
            delete copy.diagnostic.evidence;
            if (!Array.isArray(copy.diagnostic.report))
              delete copy.diagnostic.report;
          }
        }
        const outputs = Object.fromEntries(
          Object.entries(copy.checks ?? {})
            .filter(([name]) => output.includes("all") || output.includes(name))
            .map(([name, check]) => [name, check.output]),
        );
        for (const check of Object.values(copy.checks ?? {}))
          delete check.output;
        return JSON.stringify({
          ...copy,
          ...(Object.keys(outputs).length > 0 ? { outputs } : {}),
        });
      };
      const fail = (code: string, message: string, hint: string) =>
        answer({
          contractVersion: CONTRACT_VERSION,
          command: TEMPLATE_CHECK_COMMAND,
          ok: false,
          diagnostic: renderDiagnostic({ code, message, hint }),
        });
      if ("attempt" in params) {
        const retained = attempts.get(params.attempt);
        return retained
          ? answer(retained)
          : fail(
              "ATTEMPT_NOT_FOUND",
              "This attempt is unavailable.",
              "Run a new check to obtain a new attempt ID.",
            );
      }
      const { mode } = params;
      const attempt = randomUUID();
      const attemptSequence = ++sequence;
      const clock = yield* Clock.Clock;
      const capturedAt = instantClock(clock)().toString();
      let sourceContext: CheckContext = {
        answer: {},
        source: "",
        dataRevision: "",
        root: "note",
        partial: false,
        itemKey: params.key as string,
      };
      const reportContext = (context: CheckContext) => ({
        document: context.documentPath,
        language: context.language,
        root: context.root,
        selection:
          typeof params.key === "string"
            ? params.key
            : (params.example as string | undefined),
        zotlitVersion: deps.pluginVersion,
        hostVersion: deps.hostVersion,
      });
      const attachReport = <
        T extends RenderDiagnostic & {
          annotation?: { key: string; revision?: string };
        },
      >(
        context: CheckContext,
        diagnostic: T,
      ) => ({
        ...diagnostic,
        report: captureRenderReport({
          diagnostic,
          identity: {
            ...renderIdentity({
              source: context.source,
              snapshot: context.dataRevision
                ? { revision: context.dataRevision }
                : null,
              mode,
            }),
            ...(context.root === "citation"
              ? {
                  citationVariant: params.variant ?? "main",
                  ...(typeof params.example === "string" &&
                  isCitationExampleId(params.example)
                    ? { citationExample: params.example }
                    : {}),
                }
              : {}),
            ...(context.partial
              ? {
                  partialContext: context.root as PartialContext,
                  partialProfile:
                    context.profileSelector ?? params.profile ?? "default",
                }
              : {}),
            ...(diagnostic.annotation
              ? {
                  annotationId: diagnostic.annotation.key,
                  annotationRevision: diagnostic.annotation.revision,
                }
              : {}),
          },
          trigger: "explicit",
          sequence: attemptSequence,
          capturedAt,
          context: {
            ...reportContext(context),
            ...(diagnostic.annotation
              ? { root: "annotation", selection: diagnostic.annotation.key }
              : {}),
          },
        }),
      });
      const finish = (context: CheckContext, result: CheckAnswerBody) => {
        const merged: object = {
          ...context.answer,
          ...result,
          ...(result.diagnostic
            ? { diagnostic: reported(result.diagnostic) }
            : {}),
        };
        const { checks } = merged as { checks?: Record<string, ProfileCheck> };
        const answered: object = checks
          ? {
              ...merged,
              checks: Object.fromEntries(
                Object.entries(checks).map(([name, check]) => [
                  name,
                  {
                    ...check,
                    diagnostics: check.diagnostics.map((diagnostic) => ({
                      ...diagnostic,
                      ...attachReport(context, diagnostic),
                    })),
                  },
                ]),
              ),
            }
          : merged;
        const { baseline, selectedProfile } = context;
        const retained = {
          ...answered,
          command: TEMPLATE_CHECK_COMMAND,
          contractVersion: CONTRACT_VERSION,
          attempt,
          attemptContext: {
            sequence: attemptSequence,
            capturedAt,
            mode,
            sourceRevision: context.source
              ? sourceRevision(context.source)
              : null,
            dataRevision: context.dataRevision || null,
            ...reportContext(context),
          },
          ...(baseline
            ? {
                baseline: {
                  kind: baseline.kind,
                  indexedKey: context.itemKey,
                  path: baseline.path,
                  revision:
                    baseline.source === null
                      ? null
                      : sourceRevision(baseline.source),
                  profile: {
                    id:
                      baseline.stamp?.id ?? (baseline.stamp ? null : "default"),
                    stamp: baseline.stamp?.stamp ?? null,
                  },
                },
                selectedProfile,
                proposedProfileChange:
                  baseline.kind !== "synthetic" &&
                  selectedProfile !== undefined &&
                  selectedProfile.id !==
                    (baseline.stamp?.id ?? (baseline.stamp ? null : "default")),
                operation: {
                  outcome: writesUpdate(merged) ? "previewed" : "refused",
                },
              }
            : {}),
          request: {
            profile: params.profile,
            document: params.document,
            draft: params.draft,
            key: params.key,
            root: params.root,
            variant: params.variant,
            example: params.example,
            mode,
            note: params.note,
          },
        };
        attempts.set(attempt, JSON.parse(JSON.stringify(retained)) as object);
        if (attempts.size > RETAINED_ATTEMPTS)
          attempts.delete(attempts.keys().next().value!);
        return answer(retained);
      };
      let draft: { source: string; path: string } | undefined;
      if (typeof params.draft === "string") {
        const input = { origin: "draft", path: params.draft, revision: null };
        sourceContext = { ...sourceContext, documentPath: params.draft };
        const path = params.draft;
        const fs = yield* FileSystem.FileSystem;
        const read = yield* Effect.result(
          isAbsolute(path)
            ? fs
                .readFileString(path)
                .pipe(Effect.mapError((error) => draftReadMessage(error)))
            : Effect.fail("Use an absolute scratch-file path for draft."),
        );
        if (Result.isFailure(read)) {
          return finish(sourceContext, {
            ok: false,
            input,
            diagnostic: {
              code: "DRAFT_READ_FAILED",
              message: read.failure,
              hint: "Write a complete Profile document to a readable scratch file and supply its absolute path as draft.",
            },
          });
        }
        draft = { source: read.success, path };
        sourceContext = { ...sourceContext, source: draft.source };
      }
      if (mode === "update") {
        const refused = yield* Effect.gen(function* () {
          const read = yield* TemplateDataRead;
          const parent = yield* read(sourceContext.itemKey, "filename");
          if (
            parent.kind !== "data" ||
            !("indexedKey" in parent.data) ||
            typeof parent.data.indexedKey !== "string"
          )
            return finish(sourceContext, {
              ok: false,
              diagnostic: {
                code: "TARGET_NOT_FOUND",
                message: "The selected Zotero item is unavailable.",
                hint: "Select an existing item, attachment, annotation, or child-note key and run the check again.",
              },
            });
          sourceContext = {
            ...sourceContext,
            itemKey: parent.data.indexedKey,
          };
          const selected = yield* selectCheckBaseline({
            key: sourceContext.itemKey,
            note: params.note,
            existing: params.existing,
          });
          if (!selected.ok) return finish(sourceContext, selected);
          sourceContext = { ...sourceContext, baseline: selected };
          if (
            params.profile === undefined &&
            params.document === undefined &&
            params.draft === undefined &&
            selected.stamp &&
            (!selected.stamp.id ||
              !(yield* (yield* Profile).resolveProfile(selected.stamp.id)))
          )
            return finish(sourceContext, {
              ok: false,
              diagnostic: {
                code: "UNKNOWN_PROFILE_STAMP",
                message: "The baseline's Profile stamp does not resolve.",
                hint: "Select an explicit Profile with profile=<id-or-label> to preview a change, or restore the stamped Profile.",
                stamp: selected.stamp.stamp,
              },
            });
          return undefined;
        }).pipe(
          Effect.catchTag("TemplateDataError", ({ cause }) =>
            Effect.succeed(
              finish(sourceContext, {
                ok: false,
                diagnostic: {
                  code: "BASELINE_READ_FAILED",
                  message:
                    cause instanceof Error ? cause.message : String(cause),
                  hint: "Restore access to the selected Zotero source and run the update check again.",
                },
              }),
            ),
          ),
        );
        if (refused !== undefined) return refused;
      }
      const inspect = createInspectHandler(draft);
      const inspectRequest = cliInput({
        ...(params.document !== undefined
          ? { document: params.document }
          : {
              profile:
                params.profile ??
                (draft
                  ? "default"
                  : (sourceContext.baseline?.stamp?.id ?? "default")),
            }),
        ...(params["expect-source"] !== undefined
          ? { "expect-source": params["expect-source"] }
          : {}),
        source: "full",
      });
      const inspectResult = yield* inspect(inspectRequest);
      const inspected = yield* parseInspected(inspectResult);
      const { source, ...inspectedAnswer } = inspected;
      const inspectedContext: CheckContext = {
        ...sourceContext,
        answer:
          draft && inspected.document?.kind === "profile"
            ? {
                ...inspectedAnswer,
                input: {
                  origin: "draft",
                  path: draft.path,
                  revision: sourceRevision(draft.source),
                },
                problems: [],
                document: {
                  kind: "profile",
                  id: "draft",
                  label: "Draft",
                  path: draft.path,
                  problems: [],
                },
              }
            : inspectedAnswer,
        source: source ?? draft?.source ?? "",
        documentPath:
          draft?.path ?? inspected.document?.path ?? inspected.document?.id,
      };
      if (!inspected.ok) return finish(inspectedContext, {});
      if (
        inspected.document?.kind === "profile" &&
        params.document !== undefined &&
        params.profile !== undefined
      )
        return finish(inspectedContext, {
          ok: false,
          diagnostic: {
            code: "INVALID_SELECTOR",
            message:
              "Select a Profile with profile or document, one at a time.",
            hint: "Omit profile when selecting a Profile document.",
          },
        });
      if (source !== undefined && inspected.document?.kind !== "profile") {
        const document = inspected.document!;
        const root =
          document.kind === "citation"
            ? "citation"
            : (params.root as string | undefined);
        const documentContext: CheckContext = {
          ...inspectedContext,
          root: root ?? "note",
          partial: document.kind === "partial",
        };
        if (
          mode !== "create" ||
          (document.kind === "citation" && params.root !== undefined) ||
          (root !== "citation" &&
            (params.example !== undefined || params.variant !== undefined)) ||
          (document.kind === "partial" &&
            root === undefined &&
            (params.key !== undefined || params.example !== undefined))
        )
          return finish(documentContext, {
            ok: false,
            diagnostic: {
              code: "INVALID_SELECTOR",
              message:
                "The request selects a caller root or data this document does not take.",
              hint: "Select a partial caller root with root=<name> and applicable data; check a plain document in create mode.",
            },
          });
        const plain = yield* checkPlainDocument({
          params,
          mode,
          draft,
          inspect,
          inspectRequest,
          inspected,
          source,
          root,
          context: documentContext,
          attachReport,
        });
        return finish(plain.context, plain.result);
      }
      if (
        params.root !== undefined ||
        params.variant !== undefined ||
        params.example !== undefined ||
        (params.draft !== undefined && params.document !== undefined)
      )
        return finish(inspectedContext, {
          ok: false,
          diagnostic: {
            code: "INVALID_SELECTOR",
            message: "Profile checks select item data with key.",
            hint: "Use key to select item data. Check the Citation Template with document=citation, and reserve root for template-data and Shared Partial checks.",
          },
        });
      if (inspected.document?.kind !== "profile" || source === undefined)
        return finish(inspectedContext, {
          ok: false,
          diagnostic: {
            code: "INVALID_SELECTOR",
            message: "The request does not select a saved Profile document.",
            hint: "Select a Profile with profile=<id-or-label>, or a Profile document with document=<path-or-reference>.",
          },
        });
      const inspectedDocument = inspected.document;
      const profile = yield* checkProfileDocument({
        params,
        mode,
        draft,
        inspect,
        inspectRequest,
        inspected,
        inspectedDocument,
        source,
        context: inspectedContext,
        attachReport,
      });
      return finish(profile.context, profile.result);
    },
    catchRejection((rejection) =>
      JSON.stringify({
        contractVersion: CONTRACT_VERSION,
        command: TEMPLATE_CHECK_COMMAND,
        ok: false,
        diagnostic: rejectionDiagnostic(
          amendRejection(rejection, {
            hint: rejection.hint ?? INVALID_CHECK_HINT,
          }),
        ),
      }),
    ),
  );
}
