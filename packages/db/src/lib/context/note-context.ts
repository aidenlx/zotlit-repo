import type { ZoteroDatabase } from "#client/database.ts";
import type { TemplateAnnotation } from "#lib/context/zt-template-annot.ts";
import type { TemplateAttachment } from "#lib/context/zt-template-attach.ts";
import type {
  TemplateItemResolvers,
  TemplateParentItemData,
} from "#lib/context/zt-template-item.ts";
import type { Annotation } from "#lib/zt-annot.ts";
import type { Attachment } from "#lib/zt-attach.ts";
import type { TemplateCollection } from "#lib/zt-collection.ts";
import type { ItemTag } from "#lib/zt-tag.ts";
import type { Item } from "#queries/items.ts";
import type { ChildNote } from "#queries/notes.ts";
import { distinct } from "@std/collections";

import type {
  AnnotationResolvers,
  NoteTemplateContext,
  TemplateNoteLink,
} from "./zt-template-note.ts";
import { buildNoteContext } from "./zt-template-note.ts";

import { annotationToTemplateData } from "#lib/context/zt-template-annot.ts";
import { resolveTemplateAttachment } from "#lib/context/zt-template-attach.ts";
import {
  itemToTemplateBaseData,
  resolveItemCore,
  withItemPreview,
} from "#lib/context/zt-template-item.ts";
import {
  getItemCollections,
  toTemplateCollection,
} from "#lib/zt-collection.ts";
import { getZoteroIdentity } from "#queries/account.ts";
import { getAnnotationsByParent } from "#queries/annotations.ts";
import {
  getAttachmentByItemId,
  getAttachmentsByParents,
} from "#queries/attachments.ts";
import { getRelatedKeysByItemID } from "#queries/item-relations.ts";
import { getItemsByID, getItemsByKey } from "#queries/items.ts";
import { getChildNotes } from "#queries/notes.ts";
import { getItemTagsByIDs } from "#queries/tags.ts";

export type { AnnotationResolvers };

export interface NoteResolvers {
  annotation: AnnotationResolvers;
  item: TemplateItemResolvers;
  resolveChildNote?: (note: ChildNote) => TemplateNoteLink;
}

export interface ItemFacets {
  readonly tags: readonly ItemTag[];
  readonly collections: readonly TemplateCollection[];
}

export function fetchItemFacets(
  client: ZoteroDatabase,
  items: readonly Pick<Item, "itemID">[],
): Map<number, ItemFacets> {
  const itemIDs = items.map(({ itemID }) => itemID);
  const tags = getItemTagsByIDs(client, itemIDs);
  const collections = getItemCollections(client, itemIDs);
  return new Map(
    itemIDs.map((itemID) => [
      itemID,
      {
        tags: tags.get(itemID) ?? [],
        collections: collections.get(itemID) ?? [],
      },
    ]),
  );
}

export interface NoteSource {
  item: Item;
  username: string | null;
  attachments: readonly Attachment[];
  annotationsByAttachment: ReadonlyMap<number, readonly Annotation[]>;
  tagsByItemID: ReadonlyMap<number, readonly ItemTag[]>;
  collectionsByItemID: ReadonlyMap<number, readonly TemplateCollection[]>;
  relatedItems: readonly Item[];
  childNotes: readonly ChildNote[];
}

export function fetchNoteSource(
  client: ZoteroDatabase,
  item: Item,
  options: { username?: string | null } = {},
): NoteSource {
  const libraryID = item.libraryID;
  const username =
    options.username === undefined
      ? getZoteroIdentity(client).username
      : options.username;

  const attachments = getAttachmentsByParents(client, [item.itemID]);
  const annotationsByAttachment = new Map<number, Annotation[]>();
  for (const attachment of attachments) {
    annotationsByAttachment.set(
      attachment.itemID,
      getAnnotationsByParent(client, attachment.itemID),
    );
  }
  const annotationIDs = [...annotationsByAttachment.values()].flatMap(
    (annotations) => annotations.map((annotation) => annotation.itemID),
  );

  const relatedItems = getItemsByKey(
    client,
    getRelatedKeysByItemID(client, item.itemID),
    { libraryID },
  );

  const facetIDs = [item, ...relatedItems].map(({ itemID }) => itemID);
  const tagsByItemID = getItemTagsByIDs(client, [
    ...annotationIDs,
    ...facetIDs,
  ]);
  const collectionsByItemID = getItemCollections(client, facetIDs);

  const childNotes = getChildNotes(client, item.itemID);

  return {
    item,
    username,
    attachments,
    annotationsByAttachment,
    tagsByItemID,
    collectionsByItemID,
    relatedItems,
    childNotes,
  };
}

export function buildNoteContextFromSource(
  source: NoteSource,
  resolvers: NoteResolvers,
): NoteTemplateContext {
  return buildNoteContext({
    ...source,
    collectionsByItemID: new Map(
      [...source.collectionsByItemID].map(([itemID, collections]) => [
        itemID,
        collections.map(toTemplateCollection),
      ]),
    ),
    resolveChildNote: resolvers.resolveChildNote,
    ...resolvers.item,
    ...resolvers.annotation,
  });
}

export function fetchNoteContext(
  client: ZoteroDatabase,
  item: Item,
  options: {
    resolvers: NoteResolvers;
    username: string | null;
  },
): NoteTemplateContext {
  const { resolvers, username } = options;
  return buildNoteContextFromSource(
    fetchNoteSource(client, item, { username }),
    resolvers,
  );
}

export interface AnnotationParent {
  attachment: Attachment;
  tplAttachment: TemplateAttachment;
  parentItem: TemplateParentItemData | null;
}

export interface AnnotationSources {
  annotations: readonly Annotation[];
  attachments: readonly Attachment[];
  parentItems: readonly Item[];
  tagsByItemID: ReadonlyMap<number, readonly ItemTag[]>;
  username: string | null;
}

export function fetchAnnotationSources(
  client: ZoteroDatabase,
  annotations: readonly Annotation[],
  options: { username?: string | null },
): AnnotationSources {
  if (annotations.length === 0) {
    return {
      annotations,
      attachments: [],
      parentItems: [],
      tagsByItemID: new Map(),
      username: options.username ?? null,
    };
  }

  const attachments: Attachment[] = [];
  for (const itemID of distinct(annotations.map((a) => a.parentItemID))) {
    const attachment = getAttachmentByItemId(client, itemID);
    if (attachment) attachments.push(attachment);
  }
  return fetchParentSources(client, { annotations, attachments }, options);
}

export function fetchAttachmentSources(
  client: ZoteroDatabase,
  attachments: readonly Attachment[],
  options: { username?: string | null },
): AnnotationSources {
  return fetchParentSources(client, { annotations: [], attachments }, options);
}

function fetchParentSources(
  client: ZoteroDatabase,
  {
    annotations,
    attachments,
  }: {
    annotations: readonly Annotation[];
    attachments: readonly Attachment[];
  },
  options: { username?: string | null },
): AnnotationSources {
  const username =
    options.username === undefined
      ? getZoteroIdentity(client).username
      : options.username;
  const parentIDs = distinct(attachments.map((a) => a.parentItemID));
  const parentItems = getItemsByID(client, parentIDs);

  const tagsByItemID = getItemTagsByIDs(client, [
    ...annotations.map((a) => a.itemID),
    ...parentIDs,
  ]);

  return { annotations, attachments, parentItems, tagsByItemID, username };
}

export function buildAnnotationsTemplateData(
  sources: AnnotationSources,
  resolvers: AnnotationResolvers,
): Map<string, TemplateAnnotation> {
  const { annotations, tagsByItemID } = sources;
  const result = new Map<string, TemplateAnnotation>();
  const bundleByAttachment = buildAnnotationParents(sources, resolvers);

  for (const annotation of annotations) {
    const bundle = bundleByAttachment.get(annotation.parentItemID);
    if (!bundle) continue;
    result.set(
      annotation.key,
      annotationToTemplateData({
        annotation,
        tags: tagsByItemID.get(annotation.itemID) ?? [],
        getParentAttachment: () => bundle.tplAttachment,
        getParentItem: () => bundle.parentItem,
        commentToMarkdown: resolvers.commentToMarkdown,
        annotationImageLink: resolvers.annotationImageLink,
        fileLink: (anchor) => resolvers.fileLink(bundle.attachment, anchor),
      }),
    );
  }
  return result;
}

export function buildAnnotationParents(
  sources: AnnotationSources,
  resolvers: AnnotationResolvers,
): Map<number, AnnotationParent> {
  const { attachments, tagsByItemID, username } = sources;
  const parentItemsByID = new Map(
    sources.parentItems.map((item) => [item.itemID, item]),
  );

  const bundleByAttachment = new Map<number, AnnotationParent>();
  for (const attachment of attachments) {
    const parentItemData = parentItemsByID.get(attachment.parentItemID);
    let parentItem: TemplateParentItemData | null = null;
    if (parentItemData) {
      const parentBaseData = itemToTemplateBaseData({
        item: parentItemData,
        tags: tagsByItemID.get(parentItemData.itemID) ?? [],
      });
      parentItem = withItemPreview({
        ...parentBaseData,
        notePath: null,
        noteLink: () => null,
        ...resolveItemCore({
          item: parentItemData,
          baseData: parentBaseData,
          username,
          authorsShort: resolvers.authorsShort,
        }),
      });
    }
    bundleByAttachment.set(attachment.itemID, {
      attachment,
      parentItem,
      tplAttachment: resolveTemplateAttachment(attachment, resolvers),
    });
  }
  return bundleByAttachment;
}

export function fetchAnnotationsTemplateData(
  client: ZoteroDatabase,
  annotations: readonly Annotation[],
  options: {
    resolvers: AnnotationResolvers;
    username?: string | null;
  },
): Map<string, TemplateAnnotation> {
  const { resolvers, ...sourceOptions } = options;
  return buildAnnotationsTemplateData(
    fetchAnnotationSources(client, annotations, sourceOptions),
    resolvers,
  );
}
