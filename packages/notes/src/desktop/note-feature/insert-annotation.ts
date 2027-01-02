import { Effect } from "effect";

import type {
  AnnotationRecord,
  AnnotationSource,
} from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import {
  ExcerptPreparation,
  renderUntilNoDrafts,
} from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import {
  annotationAttachmentFrom,
  excerptInputs,
  excerptRequestFrom,
} from "@zotlit/annotations/obsidian/excerpt-image/request.ts";
import { buildAnnotationParents } from "@zotlit/db";
import { unknownProfileDiagnostic } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  UNRECORDED_ZOTERO_FILE,
  zoteroFileRecords,
} from "@zotlit/plugin-services/obsidian/zotero-files/file-record.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";
import { annotationOpenUri } from "@zotlit/zotero-types/uri";

import { annotationInsertData } from "#obsidian/note-feature/insert-annotation-data.ts";
import { Profile } from "#obsidian/profile/service.ts";
import {
  annotationCitation,
  buildAnnotationResolvers,
} from "#obsidian/template/annotation-render.ts";
import {
  ProfileAnnotationError,
  Template,
} from "#obsidian/template/service.ts";
import { syncTemplate } from "#obsidian/template/sync-template.ts";
import { printedZoteroFiles } from "#obsidian/template/zotero-files.ts";

export interface AnnotationInsertOptions {
  annotation: AnnotationRecord;
  source: AnnotationSource;
  sourceScope: string;
  notePath: string;
  valid: () => boolean;
}

export const prepareAnnotationInsert = Effect.fn(
  "NoteFeature.prepareAnnotationInsert",
)(function* (options: AnnotationInsertOptions) {
  const { annotation: a, source } = options;
  const pref = yield* ZoteroPref;
  const reads = yield* (yield* ZoteroReads).snapshot;
  const valid = Effect.map(
    pref.current,
    ({ dataDir }) => options.valid() && options.sourceScope === dataDir,
  );
  if (!(yield* valid)) return null;
  const paths = yield* libraryFilePaths;
  const inputs = yield* excerptInputs(reads, a.parentKey);
  const attachment = annotationAttachmentFrom({
    ...inputs,
    annotation: a,
    source,
  });
  const key = parseIndexedKey(a.key);
  if (!attachment || !key) return null;
  const request = excerptRequestFrom({
    ...inputs,
    annotation: a,
    source,
    paths,
  });
  const settings = yield* (yield* PluginSettings).current;
  const records = yield* zoteroFileRecords(reads, [attachment.indexedKey]);
  const prepared = yield* (yield* ExcerptPreparation).forCard({
    annotation: a,
    request,
    record: records.get(attachment.indexedKey) ?? UNRECORDED_ZOTERO_FILE,
    syncedPdfMd5: inputs.syncedPdfMd5,
    settings,
    notePath: options.notePath,
    valid,
  });
  if (!(yield* valid)) return null;
  const files = printedZoteroFiles(paths, {
    annotationImageLink: () => prepared.helper,
    fileNameAfterDownload: (key) => prepared.fileNameAfterDownload(key),
    refusals: () => prepared.refusals(),
  });
  const resolvers = buildAnnotationResolvers(files);
  const buildParent = () =>
    buildAnnotationParents(inputs.sources, resolvers).get(attachment.itemID)!;
  const { parentItem } = buildParent();
  const [file] = parentItem
    ? yield* (yield* NoteIndex).getNotesByItemKey(parentItem.indexedKey)
    : [];
  const profile = yield* (yield* Profile).profileOf(file);
  if (!profile.ok)
    return yield* ProfileAnnotationError.make({
      diagnostic: unknownProfileDiagnostic(profile.stamped.stamp, {
        path: file?.path,
        indexedKey: parentItem?.indexedKey,
      }),
    });
  const page = "pageIndex" in a.position ? a.position.pageIndex + 1 : null;
  const fileLink = resolvers.fileLink(attachment, { annotation: a.key, page });
  const backlink = annotationOpenUri({
    annotationKey: key.key,
    attachmentKey: attachment.key,
    groupID: key.groupID,
    pageLabel: a.pageLabel,
  });
  const templates = yield* syncTemplate;
  const template = yield* Template;
  const text = yield* renderUntilNoDrafts(
    prepared,
    Effect.suspend(() => {
      const parent = buildParent();
      const data = annotationInsertData({
        annotation: a,
        key: key.key,
        groupID: key.groupID,
        page,
        imgLink: prepared.helper,
        fileLink,
        backlink,
        parent,
        citation: () =>
          annotationCitation(parent.parentItem, a.pageLabel, templates),
      });
      return template.renderProfileAnnotation(data, {
        profile: profile.profile,
      });
    }),
  );
  if (!(yield* valid)) return null;
  const refused = files.refused();
  if (refused) return yield* refused;
  return text;
}, Effect.scoped);
