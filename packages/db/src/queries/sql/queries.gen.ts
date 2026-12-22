/** Generated from the .sql files of this directory by `pnpm --filter @zotlit/db generate:queries`. */

import type { AnnotationType } from "#lib/zt-annot.ts";
import type { LinkMode } from "#lib/zt-attach.ts";
import type { CreatorFieldMode } from "#lib/zt-creator.ts";
import type { LibraryType } from "#lib/zt-library.ts";
import type { TagType } from "#lib/zt-tag.ts";

import type { JsonText, SqlValue } from "@zotlit/sqlite";
import { query } from "@zotlit/sqlite";

export type AnnotViewAttachmentsRow = {
  itemID: number;
  key: string;
  path: string | null;
  groupID: number | null;
  annotCount: number;
};
export const annotViewAttachments = query<
  { libraryID: number; key: string },
  AnnotViewAttachmentsRow
>(
  "select a.itemID, i.key, a.path,\n  (select groupID from groups where libraryID = p.libraryID) as groupID,\n  (select count(*) from itemAnnotations as n\n    where n.parentItemID = a.itemID\n      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)) as annotCount\nfrom items as p\njoin itemAttachments as a on a.parentItemID = p.itemID\njoin items as i on i.itemID = a.itemID\nwhere p.libraryID = ? and p.key = ?\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\n  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)",
  ["libraryID", "key"],
);

export type AnnotationCountRow = { count: number };
export const annotationCount = query<
  { parentItemID: number },
  AnnotationCountRow
>(
  "select count(*) as count from itemAnnotations as n\nwhere n.parentItemID = ?\n  and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)",
  ["parentItemID"],
);

export type AnnotationLockFactsRow = {
  attachmentKey: string;
  key: string;
  isExternal: number;
  createdByUserID: number | null;
  groupID: number | null;
};
export const annotationLockFacts = query<
  { libraryID: number; attachmentKeys: string },
  AnnotationLockFactsRow
>(
  "select t.key as attachmentKey, i.key, a.isExternal, g.createdByUserID,\n  (select groupID from groups where libraryID = t.libraryID) as groupID\nfrom items as t\njoin itemAnnotations as a on a.parentItemID = t.itemID\njoin items as i on i.itemID = a.itemID\nleft join groupItems as g on g.itemID = a.itemID\nwhere t.itemID in (\n    select itemID from items\n    where libraryID = ? and key in (select value from json_each(?)))\n  and (a.isExternal <> 0 or g.createdByUserID is not null)\n  and not exists (select 1 from deletedItems as d where d.itemID in (a.itemID, t.itemID))",
  ["libraryID", "attachmentKeys"],
);

export type AnnotationParentsRow = { key: string; parentKey: string };
export const annotationParents = query<
  { libraryID: number; keys: string },
  AnnotationParentsRow
>(
  "select i.key, coalesce(paper.key, attachment.key) as parentKey\nfrom items as i\njoin itemAnnotations as a on a.itemID = i.itemID\njoin itemAttachments as t on t.itemID = a.parentItemID\njoin items as attachment on attachment.itemID = t.itemID\nleft join items as paper on paper.itemID = t.parentItemID\nwhere i.libraryID = ? and i.key in (select value from json_each(?))\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  ["libraryID", "keys"],
);

export type AnnotationsRow = {
  itemID: number;
  key: string;
  libraryID: number;
  dateAdded: string;
  dateModified: string;
  groupID: number | null;
  version: number;
  type: AnnotationType;
  text: string | null;
  comment: string | null;
  color: string | null;
  pageLabel: string | null;
  sortIndex: string;
  position: string;
  authorName: string | null;
  isExternal: number;
  createdByUserID: number | null;
  parentItemID: number;
  parentKey: string;
  tags: JsonText<{ name: string; type: TagType }[]>;
};
export const annotations = query<
  { parentItemIDs: string; libraryID: number | null; keys: string },
  AnnotationsRow
>(
  "select\n  a.itemID, i.key, i.libraryID, i.dateAdded, i.dateModified,\n  (select groupID from groups where libraryID = i.libraryID) as groupID,\n  coalesce((select clientVersion from items where itemID = a.itemID), 0) as version,\n  a.type, a.text, a.comment, a.color, a.pageLabel, a.sortIndex, a.position,\n  a.authorName, a.isExternal,\n  g.createdByUserID, a.parentItemID, p.key as parentKey,\n  (select json_group_array(json_object('name', t.name, 'type', it.type))\n    from itemTags as it join tags as t on t.tagID = it.tagID\n    where it.itemID = a.itemID) as tags\nfrom (select null as clientVersion)\ncross join itemAnnotations as a\njoin items as i on i.itemID = a.itemID\njoin items as p on p.itemID = a.parentItemID\nleft join groupItems as g on g.itemID = a.itemID\nwhere a.itemID in (\n    select itemID from itemAnnotations\n    where parentItemID in (select value from json_each(?))\n    union all\n    select itemID from items\n    where libraryID = ? and key in (select value from json_each(?)))\n  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)\norder by a.sortIndex",
  ["parentItemIDs", "libraryID", "keys"],
);

export type AttachmentPathPageRow = {
  itemID: number;
  key: string;
  linkMode: LinkMode;
  contentType: string | null;
  path: string | null;
  groupID: number | null;
  parentKey: string | null;
};
export const attachmentPathPage = query<
  { afterItemID: number; limit: number },
  AttachmentPathPageRow
>(
  "select a.itemID, i.key, a.linkMode, a.contentType, a.path,\n  (select groupID from groups where libraryID = i.libraryID) as groupID,\n  (select key from items where itemID = a.parentItemID) as parentKey\nfrom itemAttachments as a\njoin items as i on i.itemID = a.itemID\nwhere a.itemID > ?\n  and a.linkMode <> 3\n  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)\norder by a.itemID\nlimit ?",
  ["afterItemID", "limit"],
);

export type AttachmentsRow = {
  itemID: number;
  parentItemID: number | null;
  contentType: string | null;
  linkMode: LinkMode | null;
  path: SqlValue | null;
  key: string;
  libraryID: number;
  dateAdded: string;
  dateModified: string;
  groupID: number | null;
};
export const attachments = query<
  {
    parentItemIDs: string;
    itemIDs: string;
    libraryID: number | null;
    keys: string;
  },
  AttachmentsRow
>(
  "select\n  a.itemID, a.parentItemID, a.contentType, a.linkMode,\n  case a.linkMode when 3 then\n    (select v.value from itemData as t join itemDataValues as v on v.valueID = t.valueID\n      where t.itemID = a.itemID\n        and t.fieldID in (select fieldID from fieldsCombined where fieldName = 'url')\n      limit 1)\n    else a.path end as path,\n  i.key, i.libraryID, i.dateAdded, i.dateModified,\n  (select groupID from groups where libraryID = i.libraryID) as groupID\nfrom itemAttachments as a\njoin items as i on i.itemID = a.itemID\nwhere a.itemID in (\n    select itemID from itemAttachments\n    where parentItemID in (select value from json_each(?))\n    union all\n    select value from json_each(?)\n    union all\n    select itemID from items\n    where libraryID = ? and key in (select value from json_each(?)))\n  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)\norder by a.itemID",
  ["parentItemIDs", "itemIDs", "libraryID", "keys"],
);

export type BaseFieldAliasesRow = {
  itemTypeID: number | null;
  fieldID: number | null;
  fieldName: string;
};
export const baseFieldAliases = query<{ names: string }, BaseFieldAliasesRow>(
  "select m.itemTypeID, m.fieldID, b.fieldName\nfrom baseFieldMappingsCombined as m\njoin fieldsCombined as b on b.fieldID = m.baseFieldID\nwhere b.fieldName in (select value from json_each(?))",
  ["names"],
);

export type BaseFieldsRow = { fieldID: number; fieldName: string };
export const baseFields = query<{ names: string }, BaseFieldsRow>(
  "select fieldID, fieldName from fieldsCombined\nwhere custom = 0 and fieldName in (select value from json_each(?))",
  ["names"],
);

export type ChangedItemsRow = {
  key: string;
  parentKey: string | null;
  groupID: number | null;
};
export const changedItems = query<
  {
    versions: string;
    lastItemID: number;
    modified: number | string | Uint8Array;
    limit: number;
  },
  ChangedItemsRow
>(
  "with mark(markedLibraryID, markedVersion, markedClientVersion) as materialized (\n  select cast(key as integer), value ->> 0, value ->> 1 from json_each(?)\n), changed as (\n  select i.itemID, i.libraryID, i.key\n  from items as i\n  natural left join (select 0 as clientVersion)\n  left join mark on markedLibraryID = i.libraryID\n  where i.itemID > ? or i.clientDateModified >= ?\n    or i.version > coalesce(markedVersion, -1)\n    or clientVersion > coalesce(markedClientVersion, -1)\n)\nselect c.key, p.key as parentKey, g.groupID\nfrom changed as c\nleft join itemAttachments as a on a.itemID = c.itemID\nleft join itemNotes as n on n.itemID = c.itemID\nleft join items as p on p.itemID = coalesce(a.parentItemID, n.parentItemID)\nleft join groups as g on g.libraryID = c.libraryID\nlimit ?",
  ["versions", "lastItemID", "modified", "limit"],
);

export type ChildNotesRow = {
  itemID: number;
  parentItemID: number | null;
  title: string | null;
  key: string;
  libraryID: number;
  dateModified: string;
  groupID: number | null;
  trashed: number;
};
export const childNotes = query<
  { parentItemIDs: string; itemIDs: string },
  ChildNotesRow
>(
  "select n.itemID, n.parentItemID, n.title,\n  i.key, i.libraryID, i.dateModified,\n  (select groupID from groups where libraryID = i.libraryID) as groupID,\n  exists (select 1 from deletedItems as d where d.itemID = n.itemID) as trashed\nfrom itemNotes as n\njoin items as i on i.itemID = n.itemID\nwhere n.itemID in (\n    select itemID from itemNotes\n    where parentItemID in (select value from json_each(?))\n    union all\n    select value from json_each(?))\norder by n.itemID",
  ["parentItemIDs", "itemIDs"],
);

export type CitekeyWindowRow = {
  itemID: number;
  libraryID: number;
  key: string;
  citekey: SqlValue;
};
export const citekeyWindow = query<
  { afterItemID: number; throughItemID: number },
  CitekeyWindowRow
>(
  "select t.itemID, i.libraryID, i.key, v.value as citekey\nfrom itemData as t\njoin items as i on i.itemID = t.itemID\njoin itemDataValues as v on v.valueID = t.valueID\nwhere t.itemID > ? and t.itemID <= ?\n  and v.value <> ''\n  and not exists (select 1 from deletedItems as d where d.itemID = t.itemID)\n  and +t.fieldID = (select fieldID from fieldsCombined where fieldName = 'citationKey')\norder by t.itemID",
  ["afterItemID", "throughItemID"],
);

export type CollectionIDRow = { collectionID: number };
export const collectionID = query<
  { libraryID: number; collectionKey: string },
  CollectionIDRow
>(
  "select collectionID from collections as c\nwhere c.libraryID = ? and c.key = ?\n  and not exists (select 1 from deletedCollections as d where d.collectionID = c.collectionID)",
  ["libraryID", "collectionKey"],
);

export type CollectionNodesRow = {
  collectionID: number;
  collectionName: string;
  parentCollectionID: number | null;
  key: string;
};
export const collectionNodes = query<{ libraryID: number }, CollectionNodesRow>(
  "select c.collectionID, c.collectionName, c.parentCollectionID, c.key\nfrom collections as c\nwhere c.libraryID = ?\n  and not exists (select 1 from deletedCollections as d where d.collectionID = c.collectionID)",
  ["libraryID"],
);

export type IndexedItemCountRow = { count: number };
export const indexedItemCount = query<void, IndexedItemCountRow>(
  "select count(*) as count\nfrom items as i\njoin itemTypes as t on t.itemTypeID = i.itemTypeID\njoin libraries as l on l.libraryID = i.libraryID\nwhere l.type in ('user', 'group')\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  [],
);

export type IndexedItemIDsByCollectionRow = { itemID: number };
export const indexedItemIDsByCollection = query<
  { libraryID: number; collectionKey: string },
  IndexedItemIDsByCollectionRow
>(
  "with recursive subtree(collectionID) as (\n  select collectionID from collections\n  where libraryID = ? and key = ?\n    and collectionID not in (select collectionID from deletedCollections)\n  union\n  select child.collectionID from collections as child\n  join subtree as parent on child.parentCollectionID = parent.collectionID\n  where child.collectionID not in (select collectionID from deletedCollections)\n)\nselect i.itemID\nfrom items as i\njoin itemTypes as t on t.itemTypeID = i.itemTypeID\nwhere i.itemID in (\n    select m.itemID from subtree\n    cross join collectionItems as m on m.collectionID = subtree.collectionID\n    where m.itemID not in (select itemID from deletedItems))\n  and t.typeName not in ('attachment', 'note', 'annotation')\norder by i.dateModified desc",
  ["libraryID", "collectionKey"],
);

export type IndexedItemRowsRow = {
  itemID: number;
  key: string;
  dateModified: string;
};
export const indexedItemRows = query<
  { libraryID: number; from: number; to: number },
  IndexedItemRowsRow
>(
  "select i.itemID, i.key, i.dateModified\nfrom items as i\njoin itemTypes as t on t.itemTypeID = i.itemTypeID\nwhere +i.libraryID = ? and i.itemID >= ? and i.itemID < ?\n  and t.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\norder by i.itemID",
  ["libraryID", "from", "to"],
);

export type ItemDisplayRefsRow = {
  itemID: number;
  libraryID: number;
  key: string;
  groupID: number | null;
  title: SqlValue | null;
};
export const itemDisplayRefs = query<{ itemIDs: string }, ItemDisplayRefsRow>(
  "select i.itemID, i.libraryID, i.key,\n  (select groupID from groups where libraryID = i.libraryID) as groupID,\n  (select v.value from itemData as t join itemDataValues as v on v.valueID = t.valueID\n    where t.itemID = i.itemID\n      and t.fieldID in (select fieldID from fieldsCombined where fieldName = 'title')\n    limit 1) as title\nfrom items as i\nwhere i.itemID in (select value from json_each(?))\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  ["itemIDs"],
);

export type ItemHydrationSizesRow = { key: string; bytes: number };
export const itemHydrationSizes = query<
  { libraryID: number; keys: string },
  ItemHydrationSizesRow
>(
  "select i.key, 4096\n  + (select coalesce(sum(512 + 16 * (length(cast(v.value as blob)) + length(cast(f.fieldName as blob)))), 0)\n    from itemData as t\n    join itemDataValues as v on v.valueID = t.valueID\n    join fieldsCombined as f on f.fieldID = t.fieldID\n    where t.itemID = i.itemID)\n  + (select coalesce(sum(512 + 16 * (coalesce(length(cast(p.firstName as blob)), 0)\n      + coalesce(length(cast(p.lastName as blob)), 0))), 0)\n    from itemCreators as c join creators as p on p.creatorID = c.creatorID\n    where c.itemID = i.itemID) as bytes\nfrom items as i\nwhere i.libraryID = ? and i.key in (select value from json_each(?))\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\n  and exists (select 1 from itemTypesCombined as t where t.itemTypeID = i.itemTypeID\n    and t.typeName not in ('attachment', 'note', 'annotation'))",
  ["libraryID", "keys"],
);

export type ItemIDBoundsRow = { min: number | null; max: number | null };
export const itemIDBounds = query<{ libraryID: number }, ItemIDBoundsRow>(
  "select min(itemID) as min, max(itemID) as max from items where libraryID = ?",
  ["libraryID"],
);

export type ItemMarksRow = {
  libraryID: number;
  version: number;
  clientVersion: number;
  items: number;
  lastItemID: number;
  modified: string;
};
export const itemMarks = query<void, ItemMarksRow>(
  "select i.libraryID, max(i.version) as version, max(clientVersion) as clientVersion,\n  count(*) as items, max(i.itemID) as lastItemID, cast(max(i.clientDateModified) as text) as modified\nfrom items as i not indexed\nnatural left join (select 0 as clientVersion)\ngroup by i.libraryID",
  [],
);

export type ItemTagsRow = {
  itemID: number;
  type: TagType;
  tagID: number;
  name: string;
};
export const itemTags = query<{ itemIDs: string }, ItemTagsRow>(
  "select a.itemID, a.type, t.tagID, t.name\nfrom itemTags as a\njoin tags as t on t.tagID = a.tagID\nwhere a.itemID in (select value from json_each(?))\n  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)",
  ["itemIDs"],
);

export type ItemTypeByKeyRow = { typeName: string | null };
export const itemTypeByKey = query<
  { libraryID: number; key: string },
  ItemTypeByKeyRow
>(
  "select t.typeName\nfrom items as i\njoin itemTypes as t on t.itemTypeID = i.itemTypeID\nwhere i.libraryID = ? and i.key = ?\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  ["libraryID", "key"],
);

export type ItemsRow = {
  itemID: number;
  libraryID: number;
  key: string;
  dateAdded: string;
  dateModified: string;
  itemTypeID: number;
  typeName: string;
  groupID: number | null;
  primaryCreatorType: string | null;
  fields: JsonText<
    { fieldID: number; name: string; custom: number; value: unknown }[]
  >;
  creators: JsonText<
    {
      firstName: string | null;
      lastName: string | null;
      creatorType: string;
      fieldMode: CreatorFieldMode;
    }[]
  >;
};
export const items = query<
  { itemIDs: string; libraryID: number | null; keys: string },
  ItemsRow
>(
  "select\n  i.itemID, i.libraryID, i.key, i.dateAdded, i.dateModified, i.itemTypeID, y.typeName,\n  (select groupID from groups where libraryID = i.libraryID) as groupID,\n  (select c.creatorType from itemTypeCreatorTypes as p\n    join creatorTypes as c on c.creatorTypeID = p.creatorTypeID\n    where p.itemTypeID = i.itemTypeID and p.primaryField = 1 limit 1) as primaryCreatorType,\n  (select json_group_array(json_object('fieldID', f.fieldID, 'name', f.fieldName, 'custom', f.custom,\n      'value', case typeof(v.value) when 'integer' then cast(v.value as text) else v.value end))\n    from itemData as t\n    cross join fieldsCombined as f on f.fieldID = t.fieldID\n    left join itemDataValues as v on v.valueID = t.valueID\n    where t.itemID = i.itemID) as fields,\n  (select json_group_array(json_object('firstName', p.firstName, 'lastName', p.lastName,\n      'creatorType', coalesce(r.creatorType, ''), 'fieldMode', coalesce(p.fieldMode, 0))\n      order by c.orderIndex)\n    from itemCreators as c\n    left join creators as p on p.creatorID = c.creatorID\n    left join creatorTypes as r on r.creatorTypeID = c.creatorTypeID\n    where c.itemID = i.itemID) as creators\nfrom items as i\njoin itemTypes as y on y.itemTypeID = i.itemTypeID\nwhere i.itemID in (\n    select value from json_each(?)\n    union all\n    select itemID from items\n    where libraryID = ? and key in (select value from json_each(?)))\n  and y.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  ["itemIDs", "libraryID", "keys"],
);

export type ItemsAddedRow = { added: number };
export const itemsAdded = query<{ lastItemID: number }, ItemsAddedRow>(
  "select count(*) as added from items where itemID > ?",
  ["lastItemID"],
);

export type LastItemIDRow = { itemID: number };
export const lastItemID = query<void, LastItemIDRow>(
  "select coalesce(max(itemID), 0) as itemID from items",
  [],
);

export type LibrariesRow = {
  libraryID: number;
  type: LibraryType;
  version: number;
  clientVersion: number | null;
  groupID: number | null;
  name: string | null;
};
export const libraries = query<void, LibrariesRow>(
  "select l.libraryID, l.type, l.version,\n  (select clientVersion from libraries where libraryID = l.libraryID) as clientVersion,\n  g.groupID, g.name\nfrom (select null as clientVersion)\ncross join libraries as l\nleft join groups as g on g.libraryID = l.libraryID\nwhere l.type in ('user', 'group')\norder by l.libraryID",
  [],
);

export type LibraryTagNamesRow = { name: string };
export const libraryTagNames = query<{ libraryID: number }, LibraryTagNamesRow>(
  "select distinct t.name\nfrom items as i\njoin itemTags as a on a.itemID = i.itemID\njoin tags as t on t.tagID = a.tagID\nwhere i.libraryID = ?\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  ["libraryID"],
);

export type NoteItemIDsByCollectionRow = { itemID: number };
export const noteItemIDsByCollection = query<
  { libraryID: number; collectionKey: string },
  NoteItemIDsByCollectionRow
>(
  "with recursive subtree(collectionID) as (\n  select collectionID from collections\n  where libraryID = ? and key = ?\n    and collectionID not in (select collectionID from deletedCollections)\n  union\n  select child.collectionID from collections as child\n  join subtree as parent on child.parentCollectionID = parent.collectionID\n  where child.collectionID not in (select collectionID from deletedCollections)\n), member(itemID) as (\n  select m.itemID from subtree\n  cross join collectionItems as m on m.collectionID = subtree.collectionID\n  where m.itemID not in (select itemID from deletedItems)\n)\nselect n.itemID\nfrom itemNotes as n\nwhere ((n.parentItemID is null and n.itemID in (select itemID from member))\n    or n.parentItemID in (select itemID from member))\n  and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)\norder by n.itemID",
  ["libraryID", "collectionKey"],
);

export type NoteItemIDsByLibraryRow = { itemID: number };
export const noteItemIDsByLibrary = query<
  { libraryID: number },
  NoteItemIDsByLibraryRow
>(
  "select n.itemID\nfrom itemNotes as n\njoin items as i on i.itemID = n.itemID\nwhere i.libraryID = ?\n  and not exists (select 1 from deletedItems as d where d.itemID in (n.itemID, n.parentItemID))\norder by n.itemID",
  ["libraryID"],
);

export type NotesRow = {
  itemID: number;
  parentItemID: number | null;
  title: string | null;
  note: string | null;
  key: string;
  libraryID: number;
  dateAdded: string;
  dateModified: string;
  groupID: number | null;
};
export const notes = query<{ libraryID: number; keys: string }, NotesRow>(
  "select n.itemID, n.parentItemID, n.title, n.note,\n  i.key, i.libraryID, i.dateAdded, i.dateModified,\n  (select groupID from groups where libraryID = i.libraryID) as groupID\nfrom items as i\njoin itemNotes as n on n.itemID = i.itemID\nwhere i.libraryID = ? and i.key in (select value from json_each(?))\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  ["libraryID", "keys"],
);

export type PagesOfPapersRow = { itemID: number; pages: SqlValue | null };
export const pagesOfPapers = query<{ itemIDs: string }, PagesOfPapersRow>(
  "select a.itemID, v.value as pages from json_each(?) as j\ncross join itemAttachments as a on a.itemID = j.value\ncross join itemData as d on d.itemID = a.parentItemID\n  and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'pages')\ncross join itemDataValues as v on v.valueID = d.valueID",
  ["itemIDs"],
);

export type PdfAttachmentsRow = {
  itemID: number;
  libraryID: number;
  key: string;
  groupID: number | null;
};
export const pdfAttachments = query<void, PdfAttachmentsRow>(
  "select a.itemID, i.libraryID, i.key,\n  (select groupID from groups where libraryID = i.libraryID) as groupID\nfrom itemAttachments as a\njoin items as i on i.itemID = a.itemID\nwhere a.contentType = 'application/pdf' and a.linkMode <> 3 and a.parentItemID is not null\n  and not exists (select 1 from deletedItems as d where d.itemID in (a.itemID, a.parentItemID))\norder by exists (select 1 from itemAnnotations as n where n.parentItemID = a.itemID) desc,\n  i.dateAdded desc, a.itemID desc",
  [],
);

export type PdfsOfPapersRow = { itemID: number };
export const pdfsOfPapers = query<{ paperIDs: string }, PdfsOfPapersRow>(
  "select a.itemID from json_each(?) as p\ncross join itemAttachments as a on a.parentItemID = p.value\nwhere a.contentType = 'application/pdf'",
  ["paperIDs"],
);

export type ReaderTargetRow = {
  key: string;
  parentKey: string | null;
  groupID: number | null;
  selected: JsonText<{ key: string }[]>;
};
export const readerTarget = query<
  { selected: string; attachmentID: number },
  ReaderTargetRow
>(
  "select i.key, p.key as parentKey,\n  (select groupID from groups where libraryID = i.libraryID) as groupID,\n  (select json_group_array(json_object('key', n.key) order by a.sortIndex, a.itemID)\n    from itemAnnotations as a\n    join items as n on n.itemID = a.itemID\n    where +a.parentItemID = t.itemID\n      and a.itemID in (select value from json_each(?))\n      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)) as selected\nfrom itemAttachments as t\njoin items as i on i.itemID = t.itemID\nleft join items as p on p.itemID = t.parentItemID\n  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)\nwhere t.itemID = ?\n  and not exists (select 1 from deletedItems as d where d.itemID = t.itemID)",
  ["selected", "attachmentID"],
);

export type RelatedObjectsRow = { object: string };
export const relatedObjects = query<{ itemID: number }, RelatedObjectsRow>(
  "select r.object\nfrom itemRelations as r\njoin relationPredicates as p on p.predicateID = r.predicateID\nwhere r.itemID = ? and p.predicate = 'dc:relation'",
  ["itemID"],
);

export type SearchHitItemsRow = {
  itemID: number;
  libraryID: number;
  itemTypeID: number;
  key: string;
  typeName: string;
  groupID: number | null;
  primaryCreatorType: string | null;
  fields: JsonText<
    { fieldID: number | null; shown: string | null; value: string | null }[]
  >;
  creators: JsonText<
    {
      firstName: string | null;
      lastName: string | null;
      creatorType: string;
      fieldMode: CreatorFieldMode;
    }[]
  >;
};
export const searchHitItems = query<
  { fieldIDs: string; itemIDs: string },
  SearchHitItemsRow
>(
  "select i.itemID, i.libraryID, i.itemTypeID, i.key, y.typeName,\n  (select groupID from groups where libraryID = i.libraryID) as groupID,\n  (select c.creatorType from itemTypeCreatorTypes as p\n    join creatorTypes as c on c.creatorTypeID = p.creatorTypeID\n    where p.itemTypeID = i.itemTypeID and p.primaryField = 1 limit 1) as primaryCreatorType,\n  (select json_group_array(json_object('fieldID', t.fieldID, 'shown', f.fieldName,\n      'value', cast(v.value as text)))\n    from itemData as t\n    join itemDataValues as v on v.valueID = t.valueID\n    left join (select fieldID, fieldName from fieldsCombined\n      where custom = 0 and fieldName in ('title', 'date', 'citationKey')) as f on f.fieldID = t.fieldID\n    where t.itemID = i.itemID and (f.fieldID is not null\n      or t.fieldID in (select value from json_each(?)))) as fields,\n  (select json_group_array(json_object('firstName', p.firstName, 'lastName', p.lastName,\n      'creatorType', coalesce(r.creatorType, ''), 'fieldMode', coalesce(p.fieldMode, 0))\n      order by c.orderIndex)\n    from itemCreators as c\n    left join creators as p on p.creatorID = c.creatorID\n    left join creatorTypes as r on r.creatorTypeID = c.creatorTypeID\n    where c.itemID = i.itemID) as creators\nfrom json_each(?) as j\njoin items as i on i.itemID = j.value\njoin itemTypes as y on y.itemTypeID = i.itemTypeID\nwhere y.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)\norder by j.key",
  ["fieldIDs", "itemIDs"],
);

export type SettingsRow = { key: string | null; value: SqlValue | null };
export const settings = query<{ setting: string }, SettingsRow>(
  "select key, value from settings where setting = ?",
  ["setting"],
);

export type TagNamesRow = { name: string };
export const tagNames = query<void, TagNamesRow>("select name from tags", []);

export type WorkLabelsRow = {
  key: string;
  libraryID: number;
  primaryCreatorType: string | null;
  fields: JsonText<{ name: string; value: unknown }[]>;
  creators: JsonText<
    {
      firstName: string | null;
      lastName: string | null;
      creatorType: string;
      fieldMode: CreatorFieldMode;
    }[]
  >;
};
export const workLabels = query<
  { libraryID: number; keys: string },
  WorkLabelsRow
>(
  "select i.key, i.libraryID,\n  (select c.creatorType from itemTypeCreatorTypes as p\n    join creatorTypes as c on c.creatorTypeID = p.creatorTypeID\n    where p.itemTypeID = i.itemTypeID and p.primaryField = 1 limit 1) as primaryCreatorType,\n  (select json_group_array(json_object('name', f.fieldName,\n      'value', case typeof(v.value) when 'integer' then cast(v.value as text) else v.value end))\n    from itemData as t\n    cross join fieldsCombined as f on f.fieldID = t.fieldID\n    left join itemDataValues as v on v.valueID = t.valueID\n    where t.itemID = i.itemID\n      and t.fieldID in (select fieldID from fieldsCombined\n        where custom = 0 and fieldName in ('title', 'shortTitle', 'date'))) as fields,\n  (select json_group_array(json_object('firstName', p.firstName, 'lastName', p.lastName,\n      'creatorType', coalesce(r.creatorType, ''), 'fieldMode', coalesce(p.fieldMode, 0))\n      order by c.orderIndex)\n    from itemCreators as c\n    left join creators as p on p.creatorID = c.creatorID\n    left join creatorTypes as r on r.creatorTypeID = c.creatorTypeID\n    where c.itemID = i.itemID) as creators\nfrom items as i\njoin itemTypes as y on y.itemTypeID = i.itemTypeID\nwhere i.itemID in (\n    select itemID from items\n    where libraryID = ? and key in (select value from json_each(?)))\n  and y.typeName not in ('attachment', 'note', 'annotation')\n  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)",
  ["libraryID", "keys"],
);
