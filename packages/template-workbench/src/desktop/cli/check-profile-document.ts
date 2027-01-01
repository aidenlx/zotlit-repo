import type { RenderCallerSource } from "#core/render/index.ts";
import type { ProfileCheck } from "#obsidian/cli/check-profile.ts";
import { Effect, Option } from "effect";

import { serializeTemplateData } from "@zotlit/db/template-data";
import {
  bindDraftProfile,
  Profile,
} from "@zotlit/notes/obsidian/profile/service.ts";
import {
  withSelectedNote,
  withSettings,
} from "@zotlit/notes/obsidian/template/data.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { syncTemplate } from "@zotlit/notes/obsidian/template/sync-template.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import {
  parseProfileSelector,
  PROFILE_ID_LENGTH,
  PROFILE_ID_RULE,
} from "@zotlit/obsidian-kit/profile-stamp.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { replaceSuffixMarkers } from "@zotlit/templates";
import { parseLiteratureNoteTemplate } from "@zotlit/templates/facade";

import type { CheckFailure } from "./check-plain-document.ts";
import {
  attempt,
  CheckSourceThrew,
  parseInspected,
  templateDataRevision,
  thrown,
} from "./check-plain-document.ts";
import type {
  CheckOutcome,
  CheckServices,
  ProfileCheckBranch,
} from "./check.ts";
import { sourceRevision } from "./inspect.ts";
import { NoteContextRead, TemplateDataRead } from "./template-data.ts";

import {
  checkDiagnostic,
  checkComposedProfile,
  PROFILE_OUTPUTS,
} from "#obsidian/cli/check-profile.ts";
import { plannedNotePath } from "#obsidian/cli/preview-baseline.ts";

export const INVALID_PROFILE_ID = "INVALID_PROFILE_ID";

export const PROFILE_ID_MISMATCH = "PROFILE_ID_MISMATCH";

const loadRoot = Effect.fnUntraced(function* (
  key: string,
  root: "filename" | "annotation",
) {
  const read = yield* TemplateDataRead;
  return yield* read(key, root);
});

const threw = (cause: unknown) => CheckSourceThrew.make({ cause });

export const checkProfileDocument = Effect.fn(
  "TemplateWorkbenchCli.checkProfileDocument",
)(function* ({
  params,
  draft,
  inspect,
  inspectRequest,
  inspected,
  inspectedDocument,
  source,
  context,
  attachReport,
}: ProfileCheckBranch): Effect.fn.Return<CheckOutcome, never, CheckServices> {
  let profileContext = context;
  const checks: Record<string, ProfileCheck> = Object.fromEntries(
    ["structure", ...PROFILE_OUTPUTS].map((name) => [
      name,
      { status: "not-checked", diagnostics: [] },
    ]),
  );
  let caller: RenderCallerSource = { source, language: "liquid" };
  return yield* Effect.gen(function* (): Effect.fn.Return<
    CheckOutcome,
    CheckFailure,
    CheckServices
  > {
    const parsed = yield* attempt(() => parseLiteratureNoteTemplate(source));
    if (
      draft &&
      params.profile !== undefined &&
      parsed.manifest.id !==
        (inspectedDocument.profile?.id ?? inspectedDocument.profileIdentity?.id)
    )
      return {
        context: profileContext,
        result: {
          ok: false,
          checks: {
            ...checks,
            structure: { status: "failed", diagnostics: [] },
          },
          diagnostic: {
            code: PROFILE_ID_MISMATCH,
            message:
              "The draft manifest ID does not match the selected Profile.",
            hint: "Keep the selected Profile ID in the draft, or omit profile to check a standalone identity.",
          },
        },
      };
    profileContext = {
      ...profileContext,
      language: parsed.manifest.language ?? "liquid",
    };
    caller = {
      source,
      language: parsed.manifest.language ?? "liquid",
      profileId: parsed.manifest.id,
    };
    const template = yield* Template;
    if (
      !(yield* template.javascriptTemplatesEnabled) &&
      (parsed.manifest.language === "eta" ||
        parsed.manifest.frontmatter?.some((entry) => "js" in entry))
    ) {
      const entries =
        parsed.manifest.frontmatter?.flatMap((entry, index) =>
          "js" in entry
            ? [
                {
                  position: index + 1,
                  ...("key" in entry ? { key: entry.key } : {}),
                  expression: entry.js,
                },
              ]
            : [],
        ) ?? [];
      if (entries.length > 0)
        checks.properties = {
          status: "failed",
          entries: entries.map(({ position, key }) => ({
            position,
            key,
            status: "failed",
          })),
          diagnostics: entries.map(({ position, key }) => ({
            code: "property-javascript",
            part: "properties",
            position,
            ...(key ? { key } : {}),
            message: "JavaScript Templates are disabled on this device.",
            hint: "Enable JavaScript Templates or replace this entry with a JSON-e value.",
          })),
        };
      return {
        context: profileContext,
        result: {
          ok: false,
          checks,
          diagnostic: {
            code: "ETA_OPT_IN_REQUIRED",
            message: "JavaScript Templates are disabled on this device.",
            hint: "Ask the user to enable JavaScript Templates in ZotLit settings, or use Liquid and JSON-e entries.",
            evidence: {
              kind: "javascript-gate",
              enabled: false,
              source: inspected.input,
              language: parsed.manifest.language ?? "liquid",
              entries,
            },
          },
          rendering: "not-checked",
        },
      };
    }
    const document =
      yield* template.prepareLiteratureNoteTemplateSource(source);
    const selector = parseProfileSelector(document.manifest.id ?? "default");
    if (draft && selector === undefined)
      return {
        context: profileContext,
        result: {
          ok: false,
          checks: {
            ...checks,
            structure: { status: "failed", diagnostics: [] },
          },
          diagnostic: {
            code: INVALID_PROFILE_ID,
            message: PROFILE_ID_RULE,
            hint: `Set the draft manifest id to 'default' or to a Profile ID of ${PROFILE_ID_LENGTH} letters or digits, then check the draft again.`,
          },
        },
      };
    const settings = draft
      ? yield* PluginSettings.use((service) => service.current)
      : undefined;
    const profile =
      selector === undefined
        ? undefined
        : settings
          ? yield* attempt(() =>
              bindDraftProfile(settings, selector, document.manifest),
            )
          : yield* (yield* Profile).resolveProfile(selector);
    if (!profile)
      return yield* CheckSourceThrew.make({
        cause: new Error("The saved Profile does not resolve."),
      });
    if (draft)
      profileContext = {
        ...profileContext,
        answer: {
          ...profileContext.answer,
          document: {
            kind: "profile",
            id: profile.selector,
            label: profile.label ?? "Default",
            path: draft.path,
            profile: {
              id: profile.selector,
              label: profile.label ?? "Default",
              bindings: profile.bindings,
            },
            problems: [],
          },
        },
      };
    checks.structure = { status: "passed", diagnostics: [] };
    if (params.key === undefined)
      return {
        context: profileContext,
        result: {
          ok: true,
          checks,
          rendering: "not-checked",
          reason:
            "Structural validation only; provide key to check rendering with real item data.",
        },
      };
    profileContext = {
      ...profileContext,
      selectedProfile: {
        id: profile.selector,
        label: profile.label ?? "Default",
      },
    };
    const baseline = profileContext.baseline;
    const selectedNote = baseline?.path
      ? withSelectedNote({ key: profileContext.itemKey, path: baseline.path })
      : <A, E, R>(effect: Effect.Effect<A, E, R>) => effect;
    const load = (key: string, root: "filename" | "annotation") =>
      loadRoot(key, root).pipe(withSettings(profile.settings), selectedNote);
    const named = yield* load(params.key, "filename");
    const noteName = yield* Effect.option(
      attempt(() =>
        named.kind === "data"
          ? replaceSuffixMarkers(document.renderFilename(named.data), () => "")
          : null,
      ),
    );
    const newNotePath = plannedNotePath(profile, Option.getOrNull(noteName));
    const readNote = yield* NoteContextRead;
    const [note, filename] = yield* Effect.all(
      [
        readNote(params.key, { newNotePath, document }).pipe(
          withSettings(profile.settings),
          selectedNote,
        ),
        load(params.key, "filename"),
      ],
      { concurrency: "unbounded" },
    );
    if (note.kind !== "data" || filename.kind !== "data")
      return yield* CheckSourceThrew.make({
        cause: new Error("The selected Zotero item is unavailable."),
      });
    const noteData = yield* attempt(note.buildContext);
    const dataRevision = yield* attempt(() =>
      templateDataRevision(note.files, () => ({
        note: serializeTemplateData(noteData, "note"),
        filename: serializeTemplateData(filename.data, "filename"),
      })),
    );
    profileContext = { ...profileContext, dataRevision };
    const annotations = yield* Effect.forEach(
      noteData.annotations,
      (annotation) => {
        const key = annotation.indexedKey;
        return Effect.gen(function* () {
          const loaded = yield* load(key, "annotation");
          if (loaded.kind !== "data")
            return {
              key,
              error: new Error("The selected annotation is unavailable."),
            };
          const { citation: _citation, ...descriptors } =
            Object.getOwnPropertyDescriptors(loaded.data);
          const revision = yield* attempt(() =>
            templateDataRevision(loaded.files, () =>
              serializeTemplateData(
                Object.defineProperties({}, descriptors),
                "annotation",
              ),
            ),
          );
          return { key, data: loaded.data, files: loaded.files, revision };
        }).pipe(
          Effect.catchTag("TemplateDataError", ({ cause }) =>
            Effect.succeed({ key, error: cause }),
          ),
          Effect.catch((error) => Effect.succeed({ key, error })),
        );
      },
      { concurrency: "unbounded" },
    );
    const templates = yield* syncTemplate;
    const attemptResult = yield* attempt(() =>
      checkComposedProfile(templates, {
        document,
        profile,
        source,
        buildNote: note.buildContext,
        files: note.files,
        filename: filename.data,
        annotations,
        ...(baseline ? { existing: baseline.source } : {}),
      }),
    );
    Object.assign(checks, attemptResult);
    const inspectResult = yield* inspect(inspectRequest);
    const after = yield* parseInspected(inspectResult);
    if (baseline?.kind === "real") {
      const vault = yield* Vault;
      const file = yield* vault.getFileByPath(baseline.path!);
      const current = file
        ? yield* vault
            .read(file)
            .pipe(Effect.mapError(({ cause }) => threw(cause)))
        : undefined;
      if (current !== baseline.source)
        return {
          context: profileContext,
          result: {
            ok: false,
            rendering: "checked",
            diagnostic: {
              code: "BASELINE_SUPERSEDED",
              message: "The Literature Note changed during this attempt.",
              hint: "Run a new check to read the current Literature Note.",
            },
          },
        };
    }
    if (
      !after.ok ||
      sourceRevision(after.source ?? "") !== inspected.input?.revision ||
      JSON.stringify(after.freshness?.versions) !==
        JSON.stringify(inspected.freshness?.versions)
    )
      return {
        context: profileContext,
        result: {
          ok: false,
          diagnostic: {
            code: "SOURCE_SUPERSEDED",
            message: "Source changed during this attempt.",
            hint: "Run a new check to read the current source.",
          },
          freshness: {
            ...inspected.freshness,
            state: "superseded",
            after: after.freshness,
          },
          rendering: "checked",
        },
      };
    return {
      context: profileContext,
      result: {
        ok: Object.values(checks).every((check) => check.status === "passed"),
        checks,
        rendering: "checked",
      },
    };
  }).pipe(
    Effect.catch((error) =>
      Effect.sync((): CheckOutcome => {
        const diagnostic = attachReport(
          profileContext,
          checkDiagnostic(thrown(error), caller),
        );
        if (checks.structure?.status !== "passed")
          checks.structure = { status: "failed", diagnostics: [diagnostic] };
        return {
          context: profileContext,
          result: { ok: false, checks, diagnostic },
        };
      }),
    ),
  );
});
