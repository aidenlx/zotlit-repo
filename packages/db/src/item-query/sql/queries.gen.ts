/** Generated from the .sql files of this directory by `pnpm --filter @zotlit/db generate:queries`. */

import type { AnnotationType } from "#lib/zt-annot.ts";
import type { LinkMode } from "#lib/zt-attach.ts";
import type { CreatorFieldMode } from "#lib/zt-creator.ts";
import type { TagType } from "#lib/zt-tag.ts";

import type { SqlValue } from "@zotlit/sqlite";
import { query } from "@zotlit/sqlite";

export type ActivitySignalsRow = {
  itemID: number;
  added: number | null;
  read: number | null;
  note: number | null;
  annotation: number | null;
};
export const activitySignals = query<{ itemIDs: string }, ActivitySignalsRow>(
  "select i.itemID,\n  unixepoch(i.dateAdded) * 1000 as added,\n  (select max(a.lastRead) * 1000\n    from itemAttachments as a\n    where a.parentItemID = i.itemID and a.linkMode in (0, 1, 2, 3)\n      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)) as read,\n  (select max(unixepoch(r.dateModified)) * 1000\n    from itemNotes as n join items as r on r.itemID = n.itemID\n    where n.parentItemID = i.itemID\n      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)) as note,\n  (select max(unixepoch(r.dateModified)) * 1000\n    from itemAttachments as a\n    join itemAnnotations as n on n.parentItemID = a.itemID\n    join items as r on r.itemID = n.itemID\n    where a.parentItemID = i.itemID\n      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)\n      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)) as annotation\nfrom json_each(?) as p\ncross join items as i on i.itemID = p.value",
  ["itemIDs"],
);

export type AnnotationDetailsRow = {
  itemID: number;
  type: AnnotationType;
  text: string | null;
  comment: string | null;
  color: string | null;
  pageLabel: string | null;
  authorName: string | null;
  position: string;
  attachmentID: number;
  key: string;
  libraryID: number;
  linkMode: LinkMode | null;
  path: string | null;
  contentType: string | null;
  dateAdded: string;
  dateModified: string;
};
export const annotationDetails = query<
  { itemIDs: string },
  AnnotationDetailsRow
>(
  "select n.itemID, n.type, n.text, n.comment, n.color, n.pageLabel, n.authorName, n.position,\n  f.itemID as attachmentID, f.key, f.libraryID, a.linkMode, a.path, a.contentType,\n  f.dateAdded, f.dateModified\nfrom itemAnnotations as n\njoin itemAttachments as a on a.itemID = n.parentItemID\njoin items as f on f.itemID = a.itemID\nwhere n.itemID in (select value from json_each(?))",
  ["itemIDs"],
);

export type AnnotationRowCountRow = { rows: number };
export const annotationRowCount = query<
  { libraryID: number; afterItemID: number; throughItemID: number },
  AnnotationRowCountRow
>(
  "select count(*) as rows\nfrom items as i\njoin itemAnnotations as n on n.itemID = i.itemID\njoin itemAttachments as a on a.itemID = n.parentItemID\njoin items as f on f.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\nwhere +i.libraryID = ?\n  and i.itemID > ? and i.itemID <= ?\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)",
  ["libraryID", "afterItemID", "throughItemID"],
);

export type AnnotationScanPageRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: number | null;
  dateModified: number | null;
  sortIndex: string;
  attachmentID: number;
  attachmentKey: string;
  attachmentDateAdded: number | null;
  attachmentDateModified: number | null;
  attachmentLastRead: number | null;
  parentItemID: number;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
};
export const annotationScanPage = query<
  {
    libraryID: number;
    afterItemID: number;
    throughItemID: number;
    limit: number;
  },
  AnnotationScanPageRow
>(
  "select i.itemID, i.key, i.libraryID,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified,\n  n.sortIndex,\n  f.itemID as attachmentID, f.key as attachmentKey,\n  unixepoch(f.dateAdded) * 1000 as attachmentDateAdded,\n  unixepoch(f.dateModified) * 1000 as attachmentDateModified,\n  a.lastRead * 1000 as attachmentLastRead,\n  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,\n  unixepoch(p.dateAdded) * 1000 as parentDateAdded,\n  unixepoch(p.dateModified) * 1000 as parentDateModified\nfrom items as i\njoin itemAnnotations as n on n.itemID = i.itemID\njoin itemAttachments as a on a.itemID = n.parentItemID\njoin items as f on f.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\nwhere +i.libraryID = ?\n  and i.itemID > ? and i.itemID <= ?\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\norder by i.itemID\nlimit ?",
  ["libraryID", "afterItemID", "throughItemID", "limit"],
);

export type AnnotationUniverseRowsRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: number | null;
  dateModified: number | null;
  sortIndex: string;
  attachmentID: number;
  attachmentKey: string;
  attachmentDateAdded: number | null;
  attachmentDateModified: number | null;
  attachmentLastRead: number | null;
  parentItemID: number;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
};
export const annotationUniverseRows = query<
  { libraryID: number; itemIDs: string },
  AnnotationUniverseRowsRow
>(
  "select i.itemID, i.key, i.libraryID,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified,\n  n.sortIndex,\n  f.itemID as attachmentID, f.key as attachmentKey,\n  unixepoch(f.dateAdded) * 1000 as attachmentDateAdded,\n  unixepoch(f.dateModified) * 1000 as attachmentDateModified,\n  a.lastRead * 1000 as attachmentLastRead,\n  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,\n  unixepoch(p.dateAdded) * 1000 as parentDateAdded,\n  unixepoch(p.dateModified) * 1000 as parentDateModified\nfrom items as i\njoin itemAnnotations as n on n.itemID = i.itemID\njoin itemAttachments as a on a.itemID = n.parentItemID\njoin items as f on f.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\nwhere +i.libraryID = ?\n  and i.itemID in (select value from json_each(?))\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\norder by i.itemID",
  ["libraryID", "itemIDs"],
);

export type AnnotationsOfAttachmentsRow = { itemID: number };
export const annotationsOfAttachments = query<
  { libraryID: number; itemIDs: string; limit: number },
  AnnotationsOfAttachmentsRow
>(
  "select i.itemID\nfrom itemAttachments as a\njoin items as f on f.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\njoin itemAnnotations as n on n.parentItemID = a.itemID\njoin items as i on i.itemID = n.itemID\nwhere +i.libraryID = ?\n  and a.itemID in (select value from json_each(?))\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\nlimit ?",
  ["libraryID", "itemIDs", "limit"],
);

export type AnnotationsOfPapersRow = { itemID: number };
export const annotationsOfPapers = query<
  { libraryID: number; itemIDs: string; limit: number },
  AnnotationsOfPapersRow
>(
  "select i.itemID\nfrom itemAttachments as a\njoin items as f on f.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\njoin itemAnnotations as n on n.parentItemID = a.itemID\njoin items as i on i.itemID = n.itemID\nwhere +i.libraryID = ?\n  and a.parentItemID in (select value from json_each(?))\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\nlimit ?",
  ["libraryID", "itemIDs", "limit"],
);

export type AttachmentAnnotationsRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: number | null;
  dateModified: number | null;
  sortIndex: string;
  attachmentID: number;
  attachmentKey: string;
  attachmentDateAdded: number | null;
  attachmentDateModified: number | null;
  attachmentLastRead: number | null;
  parentItemID: number;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
};
export const attachmentAnnotations = query<
  {
    itemIDs: string;
    afterOuterID: number;
    afterAttachmentKey: string;
    afterSortIndex: string;
    afterKey: string;
    afterItemID: number;
    limit: number;
  },
  AttachmentAnnotationsRow
>(
  "select i.itemID, i.key, i.libraryID,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified,\n  n.sortIndex,\n  f.itemID as attachmentID, f.key as attachmentKey,\n  unixepoch(f.dateAdded) * 1000 as attachmentDateAdded,\n  unixepoch(f.dateModified) * 1000 as attachmentDateModified,\n  a.lastRead * 1000 as attachmentLastRead,\n  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,\n  unixepoch(p.dateAdded) * 1000 as parentDateAdded,\n  unixepoch(p.dateModified) * 1000 as parentDateModified\nfrom items as f\ncross join itemAttachments as a on a.itemID = f.itemID\ncross join items as p on p.itemID = a.parentItemID\ncross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID\ncross join itemAnnotations as n on n.parentItemID = f.itemID\ncross join items as i on i.itemID = n.itemID\nwhere f.itemID in (select value from json_each(?))\n  and (f.itemID, f.key, n.sortIndex, i.key, i.itemID)\n    > (?, ?, ?, ?, ?)\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\norder by f.itemID, f.key, n.sortIndex, i.key, i.itemID\nlimit ?",
  [
    "itemIDs",
    "afterOuterID",
    "afterAttachmentKey",
    "afterSortIndex",
    "afterKey",
    "afterItemID",
    "limit",
  ],
);

export type AttachmentDetailsRow = {
  itemID: number;
  key: string;
  libraryID: number;
  parentItemID: number | null;
  linkMode: LinkMode | null;
  path: string | null;
  contentType: string | null;
  dateAdded: string;
  dateModified: string;
  title: SqlValue | null;
  url: SqlValue | null;
};
export const attachmentDetails = query<
  { itemIDs: string },
  AttachmentDetailsRow
>(
  "select i.itemID, i.key, i.libraryID, a.parentItemID, a.linkMode, a.path, a.contentType,\n  i.dateAdded, i.dateModified, title.value as title, url.value as url\nfrom itemAttachments as a\njoin items as i on i.itemID = a.itemID\nleft join itemData as titleData on titleData.itemID = i.itemID\n  and titleData.fieldID in (select fieldID from fieldsCombined where fieldName = 'title' and custom = 0)\nleft join itemDataValues as title on title.valueID = titleData.valueID\nleft join itemData as urlData on urlData.itemID = i.itemID\n  and urlData.fieldID in (select fieldID from fieldsCombined where fieldName = 'url' and custom = 0)\nleft join itemDataValues as url on url.valueID = urlData.valueID\nwhere i.itemID in (select value from json_each(?))",
  ["itemIDs"],
);

export type AttachmentRowCountRow = { rows: number };
export const attachmentRowCount = query<
  { libraryID: number; afterItemID: number; throughItemID: number },
  AttachmentRowCountRow
>(
  "select count(*) as rows\nfrom items as i\njoin itemAttachments as a on a.itemID = i.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\nwhere +i.libraryID = ?\n  and i.itemID > ? and i.itemID <= ?\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and a.linkMode in (0, 1, 2, 3)\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)",
  ["libraryID", "afterItemID", "throughItemID"],
);

export type AttachmentScanPageRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: number | null;
  dateModified: number | null;
  lastRead: number | null;
  parentItemID: number;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
};
export const attachmentScanPage = query<
  {
    libraryID: number;
    afterItemID: number;
    throughItemID: number;
    limit: number;
  },
  AttachmentScanPageRow
>(
  "select i.itemID, i.key, i.libraryID,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified,\n  a.lastRead * 1000 as lastRead,\n  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,\n  unixepoch(p.dateAdded) * 1000 as parentDateAdded,\n  unixepoch(p.dateModified) * 1000 as parentDateModified\nfrom items as i\njoin itemAttachments as a on a.itemID = i.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\nwhere +i.libraryID = ?\n  and i.itemID > ? and i.itemID <= ?\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and a.linkMode in (0, 1, 2, 3)\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\norder by i.itemID\nlimit ?",
  ["libraryID", "afterItemID", "throughItemID", "limit"],
);

export type AttachmentUniverseRowsRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: number | null;
  dateModified: number | null;
  lastRead: number | null;
  parentItemID: number;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
};
export const attachmentUniverseRows = query<
  { libraryID: number; itemIDs: string },
  AttachmentUniverseRowsRow
>(
  "select i.itemID, i.key, i.libraryID,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified,\n  a.lastRead * 1000 as lastRead,\n  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,\n  unixepoch(p.dateAdded) * 1000 as parentDateAdded,\n  unixepoch(p.dateModified) * 1000 as parentDateModified\nfrom items as i\njoin itemAttachments as a on a.itemID = i.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\nwhere +i.libraryID = ?\n  and i.itemID in (select value from json_each(?))\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and a.linkMode in (0, 1, 2, 3)\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\norder by i.itemID",
  ["libraryID", "itemIDs"],
);

export type AttachmentsOfPapersRow = { itemID: number };
export const attachmentsOfPapers = query<
  { libraryID: number; itemIDs: string; limit: number },
  AttachmentsOfPapersRow
>(
  "select i.itemID\nfrom itemAttachments as a\njoin items as i on i.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\nwhere +i.libraryID = ?\n  and a.parentItemID in (select value from json_each(?))\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and a.linkMode in (0, 1, 2, 3)\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\nlimit ?",
  ["libraryID", "itemIDs", "limit"],
);

export type BaseFieldNamesRow = {
  itemTypeID: number | null;
  fieldID: number | null;
  baseFieldName: string;
};
export const baseFieldNames = query<void, BaseFieldNamesRow>(
  "select m.itemTypeID, m.fieldID, f.fieldName as baseFieldName\nfrom baseFieldMappingsCombined as m\njoin fieldsCombined as f on f.fieldID = m.baseFieldID",
  [],
);

export type CreatorNamesRow = {
  creatorID: number;
  firstName: string | null;
  lastName: string | null;
  fieldMode: CreatorFieldMode | null;
};
export const creatorNames = query<
  { afterCreatorID: number; throughCreatorID: number; words: string },
  CreatorNamesRow
>(
  "select c.creatorID, c.firstName, c.lastName, c.fieldMode\nfrom creators as c\nwhere c.creatorID > ? and c.creatorID <= ?\n  and (octet_length(c.firstName) <> length(c.firstName)\n    or octet_length(c.lastName) <> length(c.lastName)\n    or exists (select 1 from json_each(?) as value\n      where not exists (select 1 from json_each(value.value) as word\n        where not (c.firstName like '%' || word.value || '%'\n          or c.lastName like '%' || word.value || '%'))))\norder by c.creatorID",
  ["afterCreatorID", "throughCreatorID", "words"],
);

export type CreatorUseRow = { creatorID: number };
export const creatorUse = query<
  { creatorIDs: string; libraryIDs: string },
  CreatorUseRow
>(
  "select ic.creatorID\nfrom itemCreators as ic\njoin items as i on i.itemID = ic.itemID\nwhere ic.creatorID in (select value from json_each(?))\n  and +i.libraryID in (select value from json_each(?))\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\nlimit 1",
  ["creatorIDs", "libraryIDs"],
);

export type FieldNamesRow = {
  fieldID: number;
  fieldName: string;
  custom: number;
};
export const fieldNames = query<void, FieldNamesRow>(
  "select fieldID, fieldName, custom from fieldsCombined order by fieldID",
  [],
);

export type FieldValuesRow = {
  itemID: number;
  itemTypeID: number;
  fieldID: number;
  value: SqlValue | null;
};
export const fieldValues = query<
  { itemIDs: string; fieldIDs: string },
  FieldValuesRow
>(
  "select d.itemID, i.itemTypeID, d.fieldID,\n  case typeof(v.value) when 'integer' then cast(v.value as text) else v.value end as value\nfrom itemData as d\njoin items as i on i.itemID = d.itemID\njoin itemDataValues as v on v.valueID = d.valueID\nwhere d.itemID in (select value from json_each(?))\n  and d.fieldID in (select value from json_each(?))",
  ["itemIDs", "fieldIDs"],
);

export type ItemAnnotationsRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: number | null;
  dateModified: number | null;
  sortIndex: string;
  attachmentID: number;
  attachmentKey: string;
  attachmentDateAdded: number | null;
  attachmentDateModified: number | null;
  attachmentLastRead: number | null;
  parentItemID: number;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
};
export const itemAnnotations = query<
  {
    itemIDs: string;
    afterOuterID: number;
    afterAttachmentKey: string;
    afterSortIndex: string;
    afterKey: string;
    afterItemID: number;
    limit: number;
  },
  ItemAnnotationsRow
>(
  "select i.itemID, i.key, i.libraryID,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified,\n  n.sortIndex,\n  f.itemID as attachmentID, f.key as attachmentKey,\n  unixepoch(f.dateAdded) * 1000 as attachmentDateAdded,\n  unixepoch(f.dateModified) * 1000 as attachmentDateModified,\n  a.lastRead * 1000 as attachmentLastRead,\n  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,\n  unixepoch(p.dateAdded) * 1000 as parentDateAdded,\n  unixepoch(p.dateModified) * 1000 as parentDateModified\nfrom items as p\ncross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID\ncross join itemAttachments as a on a.parentItemID = p.itemID\ncross join items as f on f.itemID = a.itemID\ncross join itemAnnotations as n on n.parentItemID = f.itemID\ncross join items as i on i.itemID = n.itemID\nwhere p.itemID in (select value from json_each(?))\n  and (p.itemID, f.key, n.sortIndex, i.key, i.itemID)\n    > (?, ?, ?, ?, ?)\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\norder by p.itemID, f.key, n.sortIndex, i.key, i.itemID\nlimit ?",
  [
    "itemIDs",
    "afterOuterID",
    "afterAttachmentKey",
    "afterSortIndex",
    "afterKey",
    "afterItemID",
    "limit",
  ],
);

export type ItemAttachmentsRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: number | null;
  dateModified: number | null;
  lastRead: number | null;
  parentItemID: number;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
};
export const itemAttachments = query<
  {
    itemIDs: string;
    afterParentID: number;
    afterKey: string;
    afterItemID: number;
    limit: number;
  },
  ItemAttachmentsRow
>(
  "select i.itemID, i.key, i.libraryID,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified,\n  a.lastRead * 1000 as lastRead,\n  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,\n  unixepoch(p.dateAdded) * 1000 as parentDateAdded,\n  unixepoch(p.dateModified) * 1000 as parentDateModified\nfrom items as p\ncross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID\ncross join itemAttachments as a on a.parentItemID = p.itemID\ncross join items as i on i.itemID = a.itemID\nwhere p.itemID in (select value from json_each(?))\n  and (p.itemID, i.key, i.itemID) > (?, ?, ?)\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and a.linkMode in (0, 1, 2, 3)\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\norder by p.itemID, i.key, i.itemID\nlimit ?",
  ["itemIDs", "afterParentID", "afterKey", "afterItemID", "limit"],
);

export type ItemCollectionsRow = { itemID: number; collectionID: number };
export const itemCollections = query<{ itemIDs: string }, ItemCollectionsRow>(
  "select itemID, collectionID\nfrom collectionItems\nwhere itemID in (select value from json_each(?))",
  ["itemIDs"],
);

export type ItemCreatorsRow = {
  itemID: number;
  firstName: string | null;
  lastName: string | null;
  fieldMode: CreatorFieldMode | null;
  creatorType: string | null;
  isPrimary: number;
};
export const itemCreators = query<{ itemIDs: string }, ItemCreatorsRow>(
  "select ic.itemID, c.firstName, c.lastName, c.fieldMode, ct.creatorType,\n  coalesce(tc.primaryField, 0) as isPrimary\nfrom itemCreators as ic\njoin creators as c on c.creatorID = ic.creatorID\njoin creatorTypes as ct on ct.creatorTypeID = ic.creatorTypeID\njoin items as i on i.itemID = ic.itemID\nleft join itemTypeCreatorTypes as tc on tc.itemTypeID = i.itemTypeID\n  and tc.creatorTypeID = ic.creatorTypeID\nwhere ic.itemID in (select value from json_each(?))\norder by ic.itemID, ic.orderIndex",
  ["itemIDs"],
);

export type ItemNotesRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: number | null;
  dateModified: number | null;
  title: string | null;
  parentItemID: number;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
};
export const itemNotes = query<
  {
    itemIDs: string;
    afterParentID: number;
    afterKey: string;
    afterItemID: number;
    limit: number;
  },
  ItemNotesRow
>(
  "select i.itemID, i.key, i.libraryID,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified,\n  n.title,\n  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,\n  unixepoch(p.dateAdded) * 1000 as parentDateAdded,\n  unixepoch(p.dateModified) * 1000 as parentDateModified\nfrom items as p\ncross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID\ncross join itemNotes as n on n.parentItemID = p.itemID\ncross join items as i on i.itemID = n.itemID\nwhere p.itemID in (select value from json_each(?))\n  and (p.itemID, i.key, i.itemID) > (?, ?, ?)\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\norder by p.itemID, i.key, i.itemID\nlimit ?",
  ["itemIDs", "afterParentID", "afterKey", "afterItemID", "limit"],
);

export type ItemTagsRow = { itemID: number; name: string; type: TagType };
export const itemTags = query<{ itemIDs: string }, ItemTagsRow>(
  "select it.itemID, t.name, it.type\nfrom itemTags as it\njoin tags as t on t.tagID = it.tagID\nwhere it.itemID in (select value from json_each(?))",
  ["itemIDs"],
);

export type LibraryRowCountRow = { rows: number };
export const libraryRowCount = query<
  { libraryID: number; afterItemID: number; throughItemID: number },
  LibraryRowCountRow
>(
  "select count(*) as rows\nfrom items as i\nwhere +i.libraryID = ?\n  and i.itemID > ? and i.itemID <= ?",
  ["libraryID", "afterItemID", "throughItemID"],
);

export type LiveCollectionsRow = {
  collectionID: number;
  name: string;
  parentID: number | null;
};
export const liveCollections = query<{ libraryID: number }, LiveCollectionsRow>(
  "select c.collectionID, c.collectionName as name, c.parentCollectionID as parentID\nfrom collections as c\nwhere c.libraryID = ?\n  and not exists (select 1 from deletedCollections as d where d.collectionID = c.collectionID)",
  ["libraryID"],
);

export type MaxCreatorIDRow = { creatorID: number | null };
export const maxCreatorID = query<void, MaxCreatorIDRow>(
  "select max(creatorID) as creatorID from creators",
  [],
);

export type MaxItemIDRow = { itemID: number | null };
export const maxItemID = query<void, MaxItemIDRow>(
  "select max(itemID) as itemID from items",
  [],
);

export type PapersWithAnnotationsRow = { itemID: number };
export const papersWithAnnotations = query<
  { itemIDs: string },
  PapersWithAnnotationsRow
>(
  "select p.itemID\nfrom items as p\nwhere p.itemID in (select value from json_each(?))\n  and exists (\n    select 1\n    from itemAttachments as a\n    cross join itemAnnotations as n on n.parentItemID = a.itemID\n    where a.parentItemID = p.itemID\n      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)\n      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID))",
  ["itemIDs"],
);

export type PapersWithAttachmentsRow = { itemID: number };
export const papersWithAttachments = query<
  { itemIDs: string },
  PapersWithAttachmentsRow
>(
  "select p.itemID\nfrom items as p\nwhere p.itemID in (select value from json_each(?))\n  and exists (\n    select 1\n    from itemAttachments as a\n    where a.parentItemID = p.itemID\n      and a.linkMode in (0, 1, 2, 3)\n      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID))",
  ["itemIDs"],
);

export type PapersWithNotesRow = { itemID: number };
export const papersWithNotes = query<{ itemIDs: string }, PapersWithNotesRow>(
  "select p.itemID\nfrom items as p\nwhere p.itemID in (select value from json_each(?))\n  and exists (\n    select 1\n    from itemNotes as n\n    where n.parentItemID = p.itemID\n      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID))",
  ["itemIDs"],
);

export type RecentRowCountRow = { rows: number };
export const recentRowCount = query<{ libraryIDs: string }, RecentRowCountRow>(
  "select count(*) as rows\nfrom itemIndexItems\nwhere libraryID in (select value from json_each(?))",
  ["libraryIDs"],
);

export type RecentTopRowsRow = {
  itemID: number;
  libraryID: number;
  key: string;
  activity: number | null;
};
export const recentTopRows = query<
  { libraryIDs: string; limit: number },
  RecentTopRowsRow
>(
  "select itemID, libraryID, key, activity\nfrom itemIndexItems\nwhere libraryID in (select value from json_each(?))\norder by activity desc, key\nlimit ?",
  ["libraryIDs", "limit"],
);

export type RecentUsedRowsRow = {
  itemID: number;
  libraryID: number;
  key: string;
  activity: number | null;
};
export const recentUsedRows = query<{ keys: string }, RecentUsedRowsRow>(
  "select d.itemID, d.libraryID, d.key, d.activity\nfrom json_each(?) as j\ncross join itemIndexItems as d on d.key = j.value ->> 1 and d.libraryID = j.value ->> 0",
  ["keys"],
);

export type RelationAnnotationsRow = {
  attachmentID: number;
  parentItemID: number;
};
export const relationAnnotations = query<
  { libraryID: number; itemIDs: string },
  RelationAnnotationsRow
>(
  "select distinct f.itemID as attachmentID, p.itemID as parentItemID\nfrom itemAttachments as a\njoin items as f on f.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\njoin itemAnnotations as n on n.parentItemID = f.itemID\njoin items as i on i.itemID = n.itemID\nwhere +i.libraryID = ?\n  and i.itemID in (select value from json_each(?))\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  ["libraryID", "itemIDs"],
);

export type RelationAttachmentsRow = { itemID: number };
export const relationAttachments = query<
  { libraryID: number; itemIDs: string },
  RelationAttachmentsRow
>(
  "select distinct p.itemID\nfrom itemAttachments as a\njoin items as f on f.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\njoin itemTypesCombined as t on t.itemTypeID = p.itemTypeID\nwhere +f.libraryID = ?\n  and f.itemID in (select value from json_each(?))\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and a.linkMode in (0, 1, 2, 3)\n  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)",
  ["libraryID", "itemIDs"],
);

export type ScanPageRow = {
  itemID: number;
  key: string;
  itemType: string;
  dateAdded: number | null;
  dateModified: number | null;
};
export const scanPage = query<
  {
    libraryID: number;
    afterItemID: number;
    throughItemID: number;
    limit: number;
  },
  ScanPageRow
>(
  "select i.itemID, i.key, t.typeName as itemType,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified\nfrom items as i\njoin itemTypesCombined as t on t.itemTypeID = i.itemTypeID\nwhere +i.libraryID = ?\n  and i.itemID > ? and i.itemID <= ?\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\norder by i.itemID\nlimit ?",
  ["libraryID", "afterItemID", "throughItemID", "limit"],
);

export type TagNamesRow = { itemID: number; name: string };
export const tagNames = query<{ itemIDs: string }, TagNamesRow>(
  "select it.itemID, t.name\nfrom itemTags as it\njoin tags as t on t.tagID = it.tagID\nwhere it.itemID in (select value from json_each(?))",
  ["itemIDs"],
);

export type TagPageRow = { tagID: number; name: string };
export const tagPage = query<{ afterTagID: number; limit: number }, TagPageRow>(
  "select tagID, name from tags where tagID > ? order by tagID limit ?",
  ["afterTagID", "limit"],
);

export type TagUseRow = { tagID: number };
export const tagUse = query<{ tagIDs: string; libraryIDs: string }, TagUseRow>(
  "select t.tagID\nfrom tags as t\nwhere t.tagID in (select value from json_each(?))\n  and exists (\n    select 1\n    from itemTags as it\n    join items as i on i.itemID = it.itemID\n    where it.tagID = t.tagID\n      and +i.libraryID in (select value from json_each(?))\n      and not exists (select 1 from deletedItems as d where d.itemID = i.itemID))",
  ["tagIDs", "libraryIDs"],
);

export type TagValuesRow = {
  itemID: number;
  tagID: number;
  name: string;
  type: TagType;
};
export const tagValues = query<
  {
    afterItemID: number;
    afterTagID: number;
    throughItemID: number;
    libraryID: number;
    limit: number;
  },
  TagValuesRow
>(
  "select it.itemID, it.tagID, t.name, it.type\nfrom itemTags as it\njoin items as i on i.itemID = it.itemID\njoin tags as t on t.tagID = it.tagID\nwhere (it.itemID, it.tagID) > (?, ?)\n  and it.itemID <= ?\n  and +i.libraryID = ?\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\norder by it.itemID, it.tagID\nlimit ?",
  ["afterItemID", "afterTagID", "throughItemID", "libraryID", "limit"],
);

export type TaggedPapersRow = { libraryID: number; paperID: number };
export const taggedPapers = query<
  { name: string; limit: number },
  TaggedPapersRow
>(
  "select i.libraryID,\n  coalesce(\n    (select a.parentItemID\n      from itemAnnotations as n join itemAttachments as a on a.itemID = n.parentItemID\n      where n.itemID = it.itemID),\n    (select parentItemID from itemAttachments where itemID = it.itemID),\n    (select parentItemID from itemNotes where itemID = it.itemID),\n    it.itemID) as paperID\nfrom itemTags as it\njoin items as i on i.itemID = it.itemID\nwhere it.tagID = (select tagID from tags where name = ?)\nlimit ?",
  ["name", "limit"],
);

export type TextSweepWindowRow = { itemID: number };
export const textSweepWindow = query<
  {
    afterItemID: number;
    throughItemID: number;
    fieldIDs: string;
    pattern: string;
    libraryID: number;
    limit: number;
  },
  TextSweepWindowRow
>(
  "select distinct d.itemID\nfrom itemData as d\ncross join itemDataValues as v on v.valueID = d.valueID\ncross join items as i on i.itemID = d.itemID\nwhere d.itemID > ? and d.itemID <= ?\n  and +d.fieldID in (select value from json_each(?))\n  and (typeof(v.value) <> 'text' or instr(v.value, char(0)) > 0 or v.value like ?)\n  and +i.libraryID = ?\norder by d.itemID\nlimit ?",
  ["afterItemID", "throughItemID", "fieldIDs", "pattern", "libraryID", "limit"],
);

export type UniverseRowsRow = {
  itemID: number;
  key: string;
  itemType: string;
  dateAdded: number | null;
  dateModified: number | null;
};
export const universeRows = query<
  { libraryID: number; itemIDs: string },
  UniverseRowsRow
>(
  "select i.itemID, i.key, t.typeName as itemType,\n  unixepoch(i.dateAdded) * 1000 as dateAdded,\n  unixepoch(i.dateModified) * 1000 as dateModified\nfrom items as i\njoin itemTypesCombined as t on t.itemTypeID = i.itemTypeID\nwhere +i.libraryID = ?\n  and i.itemID in (select value from json_each(?))\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\norder by i.itemID",
  ["libraryID", "itemIDs"],
);
