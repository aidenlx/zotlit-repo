import type {
  RenderCallerSource,
  RenderDiagnostic,
} from "#core/render/index.ts";
import { parseYaml, stringifyYaml } from "obsidian";

import type { NoteTemplateContext } from "@zotlit/db";
import { prepareManagedFrontmatter } from "@zotlit/notes/core/note-feature/frontmatter.ts";
import type { RenderWarning } from "@zotlit/notes/core/template/render-diagnostic.ts";
import { applyComposedFrontmatter } from "@zotlit/notes/obsidian/note-feature/compose.ts";
import type { ResolvedProfile } from "@zotlit/notes/obsidian/profile/bindings.ts";
import type { TemplateOperations } from "@zotlit/notes/obsidian/template/service.ts";
import type { PreviewFiles } from "@zotlit/notes/obsidian/template/zotero-files.ts";
import { previewFileDiagnostics } from "@zotlit/notes/obsidian/template/zotero-files.ts";
import { replaceSuffixMarkers } from "@zotlit/templates";
import { stringifyFrontmatterInOrder } from "@zotlit/templates/frontmatter";
import { FRONTMATTER_ABSENT } from "@zotlit/templates/frontmatter-merge";
import type { EvaluatedFrontmatterField } from "@zotlit/templates/frontmatter-merge";

import { previewBaseline, previewUpdatedBody } from "./preview-baseline.ts";

import {
  engineEvidence,
  renderFailureDiagnosticWithCallSite,
} from "#core/render/index.ts";

export const PROFILE_OUTPUTS = [
  "filename",
  "properties",
  "fold",
  "frontmatter",
  "body",
  "managed",
  "annotations",
] as const;
export type ProfileOutput = (typeof PROFILE_OUTPUTS)[number];
export interface ProfileCheck {
  status: "passed" | "failed" | "not-checked";
  behavior?: "static-body" | "managed-region";
  output?: unknown;
  warnings?: (RenderWarning & {
    annotation?: { key: string; revision?: string };
  })[];
  diagnostics: (RenderDiagnostic & {
    hint: string;
    key?: string;
    annotation?: { key: string; revision?: string };
  })[];
  entries?: {
    key?: string;
    position?: number;
    status: ProfileCheck["status"];
  }[];
}

export function previewPropertyRows(
  fields: readonly EvaluatedFrontmatterField[],
) {
  return fields.map((field) => {
    const missing =
      field.value === undefined || field.value === FRONTMATTER_ABSENT;
    return {
      key: field.key,
      position: field.position!,
      missing,
      ...(missing ? {} : { value: field.value }),
    };
  });
}

export function checkDiagnostic(error: unknown, caller: RenderCallerSource) {
  const diagnostic = renderFailureDiagnosticWithCallSite(error, caller);
  return {
    ...diagnostic,
    evidence: engineEvidence(error, caller),
    hint:
      diagnostic.code === "javascript-templates-off"
        ? "Ask the user to turn on JavaScript templates in ZotLit settings, then run template-check again."
        : "Repair the reported source, then run template-check again. Use attempt=<id> evidence=full to read this attempt's original engine report.",
  };
}

export function checkSucceeded({ status, warnings = [] }: ProfileCheck) {
  return (
    status === "passed" || (status === "not-checked" && warnings.length > 0)
  );
}

export function withFileDiagnostics(
  check: ProfileCheck,
  files: PreviewFiles | undefined,
  annotation?: { key: string; revision?: string },
): ProfileCheck {
  const { diagnostics, warnings } = previewFileDiagnostics(
    files,
    annotation ? "annotation" : "render",
  );
  if (warnings.length > 0) {
    check.warnings = warnings.map((warning) => ({ ...warning, annotation }));
    if (check.status === "passed") check.status = "not-checked";
  }
  for (const diagnostic of diagnostics) {
    check.status = "failed";
    check.diagnostics.push({
      ...diagnostic,
      annotation,
      hint: "Do what the message says for each file, then run template-check again. ZotLit does not write this text until then.",
    });
  }
  return check;
}

export function checkComposedProfile(
  templates: Pick<TemplateOperations, "render" | "frontmatterFields">,
  input: {
    document: ReturnType<
      TemplateOperations["prepareLiteratureNoteTemplateSource"]
    >;
    profile: ResolvedProfile;
    source: string;
    buildNote: () => NoteTemplateContext;
    files: PreviewFiles;
    filename: object;
    existing?: string | null;
    annotations: readonly {
      key: string;
      revision?: string;
      data?: object;
      files?: PreviewFiles;
      error?: unknown;
    }[];
  },
): Record<ProfileOutput, ProfileCheck> {
  const { document, profile, source, existing } = input;
  const note = input.buildNote();
  const caller = {
    source,
    language: document.manifest.language ?? "liquid",
    profileId: document.manifest.id,
  } as const;
  const unchecked = (): ProfileCheck => ({
    status: "not-checked",
    diagnostics: [],
  });
  const checks: Record<ProfileOutput, ProfileCheck> = {
    filename: unchecked(),
    properties: unchecked(),
    fold: unchecked(),
    frontmatter: unchecked(),
    body: unchecked(),
    managed: unchecked(),
    annotations: unchecked(),
  };
  const run = (name: ProfileOutput, operation: () => unknown) => {
    const check: ProfileCheck = { status: "passed", diagnostics: [] };
    checks[name] = check;
    try {
      check.output = operation();
    } catch (error) {
      checks[name] = {
        status: "failed",
        diagnostics: [checkDiagnostic(error, caller)],
      };
    }
  };
  run("filename", () =>
    replaceSuffixMarkers(document.renderFilename(input.filename), () => ""),
  );
  const updating = existing !== undefined;
  const annotations: {
    key: string;
    check: ProfileCheck;
    citation?: unknown;
  }[] = [];
  const pushFailure = (
    annotation: (typeof input.annotations)[number],
    error: unknown,
  ) => {
    annotations.push({
      key: annotation.key,
      check: {
        status: "failed",
        diagnostics: [
          {
            ...checkDiagnostic(error, caller),
            part: "annotation",
            annotation: {
              key: annotation.key,
              revision: annotation.revision,
            },
          },
        ],
      },
    });
  };
  for (const annotation of input.annotations) {
    if (annotation.error !== undefined) {
      pushFailure(annotation, annotation.error);
      continue;
    }
    try {
      if (annotation.data === undefined)
        throw new Error("The selected annotation is unavailable.");
      const output = document.renderAnnotation(annotation.data);
      const citation =
        "citation" in annotation.data ? annotation.data.citation : undefined;
      annotations.push({
        key: annotation.key,
        ...(citation === undefined ? {} : { citation }),
        check: withFileDiagnostics(
          { status: "passed", output, diagnostics: [] },
          annotation.files,
          { key: annotation.key, revision: annotation.revision },
        ),
      });
    } catch (error) {
      pushFailure(annotation, error);
    }
  }
  const warnings = annotations.flatMap(({ check }) => check.warnings ?? []);
  checks.annotations = {
    ...(warnings.length > 0 ? { warnings } : {}),
    status: annotations.some(({ check }) => check.status === "failed")
      ? "failed"
      : annotations.some(({ check }) => check.status === "not-checked")
        ? "not-checked"
        : "passed",
    output: annotations,
    entries: annotations.map(({ key, check }) => ({
      key,
      status: check.status,
    })),
    diagnostics: annotations.flatMap(({ check }) => check.diagnostics),
  };
  run("properties", () => {
    const result = prepareManagedFrontmatter(
      document.frontmatter,
      note,
      Temporal.Now.instant(),
    );
    const fields =
      "failures" in result
        ? result.evaluation.values
        : result.prepared.kind === "document"
          ? result.prepared.fields
          : [];
    return { result, fields };
  });
  if (!updating) run("body", () => document.renderForCreate(note));
  if (checks.properties.status === "passed") {
    const { result, fields } = checks.properties.output as {
      result: ReturnType<typeof prepareManagedFrontmatter>;
      fields: readonly EvaluatedFrontmatterField[];
    };
    checks.properties.output = structuredClone(previewPropertyRows(fields)).map(
      (row, index) =>
        updating
          ? {
              ...row,
              merge: fields[index]!.merge,
              omission: row.missing
                ? fields[index]!.value === FRONTMATTER_ABSENT &&
                  fields[index]!.merge === "replace"
                  ? "static-key-deleted"
                  : "preserved"
                : undefined,
            }
          : row,
    );
    if (updating) {
      const rows = checks.properties.output as object[];
      document.manifest.frontmatter?.forEach((entry, index) => {
        if (
          !("key" in entry) &&
          !fields.some((field) => field.position === index + 1)
        )
          rows.push({
            position: index + 1,
            missing: true,
            omission: "spread-omitted",
            merge: entry.merge ?? "replace",
          });
      });
    }
    checks.properties.entries = document.manifest.frontmatter?.map(
      (entry, index) => ({
        ...("key" in entry ? { key: entry.key } : {}),
        position: index + 1,
        status:
          "failures" in result &&
          result.evaluation.errors.some((error) => error.position === index + 1)
            ? "failed"
            : "passed",
      }),
    );
    if ("failures" in result) {
      checks.properties.status = "failed";
      checks.properties.diagnostics = result.evaluation.errors.map(
        ({ error, key, position }) => ({
          ...checkDiagnostic(error, caller),
          key,
          position,
        }),
      );
    } else {
      run("fold", () => {
        const frontmatter: Record<string, unknown> = updating
          ? previewBaseline(existing).frontmatter
          : {};
        applyComposedFrontmatter({ template: templates }, frontmatter, {
          context: note,
          itemKey: note.indexedKey,
          profile,
          prepared: result.prepared,
          onConflict: (key, detail) =>
            checks.fold.diagnostics.push({
              code: "property-append-conflict",
              params: { key },
              position: detail.position,
              hint: "Use compatible array values or change the entry's merge strategy.",
            }),
        });
        return frontmatter;
      });
      if (checks.fold.status === "passed")
        run("frontmatter", () =>
          updating
            ? stringifyYaml(checks.fold.output)
            : stringifyFrontmatterInOrder(
                checks.fold.output as Record<string, unknown>,
                result.prepared.kind === "document" ? result.prepared.keys : [],
              ),
        );
      if (checks.frontmatter.status === "passed")
        checks.fold.output = parseYaml(checks.frontmatter.output as string);
    }
  }
  if (!updating) {
    checks.body = withFileDiagnostics(checks.body, input.files);
    run("managed", () => document.renderForUpdate(input.buildNote()));
    return checks;
  }
  run("body", () =>
    previewUpdatedBody(
      previewBaseline(existing).body ??
        document.renderForCreate(input.buildNote()),
      document,
      note,
    ),
  );
  if (checks.body.status === "failed") {
    run("managed", () => document.renderForUpdate(input.buildNote()));
    return checks;
  }
  const { body, managed } = checks.body.output as ReturnType<
    typeof previewUpdatedBody
  >;
  checks.body.output = body;
  checks.body.behavior = managed === null ? "static-body" : "managed-region";
  checks.body = withFileDiagnostics(checks.body, input.files);
  run("managed", () => managed);
  return checks;
}
