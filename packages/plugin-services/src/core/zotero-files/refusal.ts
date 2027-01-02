import { Schema } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";

const Subject = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("annotation"),
    key: Schema.String,
    pageLabel: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    key: Schema.String,
    name: Schema.String,
  }),
]);

const FileProblem = Schema.Union([
  Schema.Struct({
    reason: Schema.Literals([
      "no-local-files",
      "not-downloaded",
      "missing",
      "outdated",
      "reader-unavailable",
      "not-drawn",
      "no-zotero-image",
      "not-saved",
    ]),
  }),
  Schema.Struct({
    reason: Schema.Literal("folder-not-approved"),
    folder: Schema.String,
  }),
]);

const Refusal = Schema.Struct({ subject: Subject, problem: FileProblem });

export type ZoteroFileSubject = typeof Subject.Type;
export type ZoteroImageSubject = Extract<
  ZoteroFileSubject,
  { kind: "annotation" }
>;
export type ZoteroFileProblem = typeof FileProblem.Type;
export type ZoteroFileRefusal = typeof Refusal.Type;

const REASON_TEXT: Record<ZoteroFileProblem["reason"], () => string> = {
  "no-local-files": m.zotero_file_refused_no_local_files,
  "not-downloaded": m.zotero_file_refused_not_downloaded,
  missing: m.zotero_file_refused_missing,
  outdated: m.zotero_file_refused_outdated,
  "folder-not-approved": m.zotero_file_refused_folder_not_approved,
  "reader-unavailable": m.zotero_file_refused_reader_unavailable,
  "not-drawn": m.zotero_file_refused_not_drawn,
  "no-zotero-image": m.zotero_file_refused_no_zotero_image,
  "not-saved": m.zotero_file_refused_not_saved,
};

export function uncheckedImagesMessage(
  subjects: readonly ZoteroImageSubject[],
) {
  return m.zotero_images_unchecked({
    images: [...new Set(subjects.map(imageSubjectText))].join(", "),
  });
}

function imageSubjectText(subject: ZoteroImageSubject): string {
  return subject.pageLabel
    ? m.zotero_file_subject_page({ page: subject.pageLabel })
    : m.zotero_file_subject_annotation({ key: subject.key });
}

function subjectText({ subject, problem }: ZoteroFileRefusal): string {
  if (subject.kind === "annotation") return imageSubjectText(subject);
  return problem.reason === "folder-not-approved"
    ? m.zotero_file_subject_in_folder({
        name: subject.name,
        folder: problem.folder,
      })
    : subject.name;
}

export class ZoteroFilesRefused extends Schema.TaggedError<
  ZoteroFilesRefused,
  { readonly brand: unique symbol }
>()("ZoteroFilesRefused", {
  refusals: Schema.NonEmptyArray(Refusal),
}) {
  get groups(): readonly { text: string; subjects: readonly string[] }[] {
    return Array.from(
      Map.groupBy(this.refusals, ({ problem }) => problem.reason),
      ([reason, refusals]) => ({
        text: REASON_TEXT[reason](),
        subjects: [...new Set(refusals.map(subjectText))],
      }),
    );
  }

  override get message(): string {
    return this.groups
      .map(({ text, subjects }) => `${text} ${subjects.join(", ")}`)
      .join("\n");
  }
}

/** The user stopped the wait for a download. This ends the whole write. */
export class ZoteroDownloadCancelled extends Schema.TaggedError<
  ZoteroDownloadCancelled,
  { readonly brand: unique symbol }
>()("ZoteroDownloadCancelled", {}) {
  override get message(): string {
    return m.zotero_file_download_cancelled();
  }
}

export type ZoteroFilesError = ZoteroFilesRefused | ZoteroDownloadCancelled;

export const isZoteroFilesError = Schema.is(
  Schema.Union([ZoteroFilesRefused, ZoteroDownloadCancelled]),
);

export function refusalOf(
  refusals: readonly ZoteroFileRefusal[],
): ZoteroFilesRefused | undefined {
  const [first, ...rest] = refusals;
  return first && ZoteroFilesRefused.make({ refusals: [first, ...rest] });
}
