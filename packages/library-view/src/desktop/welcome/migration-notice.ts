import type { LiteratureNoteTemplateMigrationResult } from "@zotlit/notes/desktop/template/migration.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { LegacyRenderDifference } from "@zotlit/templates/facade";

const DIFFERENCE_LABELS: Readonly<Record<string, (() => string) | undefined>> =
  {
    "create output": m.notice_template_conversion_difference_create,
    "update output": m.notice_template_conversion_difference_update,
    "filename output": m.notice_template_conversion_difference_filename,
    "annotation output": m.notice_template_conversion_difference_annotation,
    "main citation output":
      m.notice_template_conversion_difference_main_citation,
    "alternate citation output":
      m.notice_template_conversion_difference_alternate_citation,
  } satisfies Record<LegacyRenderDifference, () => string>;

export function templateMigrationNotice(
  result: LiteratureNoteTemplateMigrationResult,
): string {
  if (result.outcome === "converted") {
    if (result.frontmatterFailures.length > 0)
      return m.notice_literature_note_template_conversion_frontmatter_review({
        fields: result.frontmatterFailures.join(", "),
      });
    if (result.pendingCleanup.length > 0)
      return m.notice_literature_note_template_conversion_pending_cleanup({
        files: result.pendingCleanup.join(", "),
      });
    return result.kept.length > 0
      ? m.notice_literature_note_template_conversion_kept({
          files: result.kept.join(", "),
        })
      : m.notice_literature_note_template_conversion_success();
  }
  switch (result.diagnostic.code) {
    case "legacy-render-mismatch":
      return m.notice_literature_note_template_conversion_mismatch({
        difference:
          DIFFERENCE_LABELS[result.diagnostic.difference]?.() ??
          result.diagnostic.difference,
        files: result.diagnostic.files.join(", "),
      });
    case "unsupported-legacy-template":
      return m.notice_literature_note_template_conversion_unsupported({
        detail: result.diagnostic.message,
        files: result.diagnostic.files.join(", "),
      });
    case "legacy-frontmatter-inert":
      return m.notice_literature_note_template_conversion_frontmatter_inert({
        fields: result.diagnostic.fields.join(", "),
      });
    case "no-verification-item":
      return m.notice_literature_note_template_conversion_no_item();
    case "no-verification-annotation":
      return m.notice_literature_note_template_conversion_no_annotation();
    case "converted-document-exists":
      return m.notice_literature_note_template_conversion_exists();
    case "no-legacy-templates":
      return m.notice_literature_note_template_conversion_none();
    case "conversion-failed":
      return m.notice_literature_note_template_conversion_failed({
        detail: result.diagnostic.message,
      });
  }
}
