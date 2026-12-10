import { isItemKey } from "@zotlit/zotero-types/keys";
import type { CollectionData as WebApiCollectionData } from "@zotlit/zotero-api";

import type {
  FakeLibrary,
  FakeLibraryRef,
  FakeZoteroApi,
} from "./fake-zotero-api.ts";

export const LIBRARY_CHANGE_PATH = "/__fixture/library-change";
export const LIBRARY_STATE_PATH = "/__fixture/library-state";
export const LIBRARY_PAGE_PATH = "/__fixture/library";

export const LIBRARY_OPERATIONS = [
  "add-item",
  "edit-item",
  "trash-item",
  "restore-item",
  "delete-item",
  "add-collection",
  "edit-collection",
  "delete-collection",
] as const;

export interface LibraryChange {
  readonly library: FakeLibraryRef;
  readonly operation: (typeof LIBRARY_OPERATIONS)[number];
  readonly key: string;
  readonly fields?: Readonly<Record<string, unknown>>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseChange(value: unknown): LibraryChange {
  if (!record(value) || !record(value.library))
    throw new Error("Choose a library");
  const { type, id } = value.library;
  const { key, operation, fields = {} } = value;
  if ((type !== "user" && type !== "group") || typeof id !== "number") {
    throw new Error("Choose a library type (user or group) and numeric ID");
  }
  if (typeof key !== "string" || !isItemKey(key))
    throw new Error("Enter a valid Zotero object key");
  const chosen = LIBRARY_OPERATIONS.find(
    (candidate) => candidate === operation,
  );
  if (!chosen) throw new Error("Choose a library operation");
  if (!record(fields)) throw new Error("Fields must be a JSON object");
  return { library: { type, id }, operation: chosen, key, fields };
}

function libraries(apis: readonly FakeZoteroApi[]): FakeLibrary[] {
  return apis.flatMap((api) => [api.user, ...api.groups.values()]);
}

function collectionData(
  key: string,
  fields: Readonly<Record<string, unknown>>,
): Pick<WebApiCollectionData, "key" | "name" | "parentCollection" | "relations" | "deleted"> {
  const { name, parentCollection } = fields;
  if (
    typeof name !== "string" ||
    !(parentCollection === false || typeof parentCollection === "string")
  ) {
    throw new Error(
      "Collection fields need a name and parentCollection (key or false)",
    );
  }
  return { ...fields, key, name, parentCollection };
}

function applyChange(
  library: FakeLibrary,
  { operation, key, fields = {} }: LibraryChange,
): number {
  switch (operation) {
    case "add-item": {
      if (library.items.has(key)) throw new Error(`Item ${key} already exists`);
      const { itemType } = fields;
      if (typeof itemType !== "string" || !itemType)
        throw new Error("Enter an itemType");
      return library.putItem({
        dateAdded: "2026-01-05T10:00:00Z",
        dateModified: "2026-01-05T10:00:00Z",
        ...fields,
        key,
        itemType,
      });
    }
    case "edit-item":
      return library.updateItem(key, fields);
    case "trash-item":
      return library.trashItem(key);
    case "restore-item":
      return library.restoreItem(key);
    case "delete-item":
      if (!library.items.has(key)) throw new Error(`No item ${key}`);
      return library.deleteItem(key);
    case "add-collection":
      if (library.collections.has(key))
        throw new Error(`Collection ${key} already exists`);
      return library.putCollection(
        collectionData(key, { parentCollection: false, ...fields }),
      );
    case "edit-collection": {
      const previous = library.collections.get(key);
      if (!previous) throw new Error(`No collection ${key}`);
      return library.putCollection(
        collectionData(key, { ...previous.data, ...fields }),
      );
    }
    case "delete-collection":
      if (!library.collections.has(key))
        throw new Error(`No collection ${key}`);
      return library.deleteCollection(key);
  }
}

export function libraryState(apis: readonly FakeZoteroApi[]) {
  return libraries(apis).map((library) => ({
    ref: library.ref,
    name: library.name,
    version: library.version,
    items: [...library.items.values()].map(({ data }) => ({
      key: data.key,
      label: data.title || data.note || data.annotationComment || data.itemType,
    })),
    collections: [...library.collections.values()].map(({ data }) => ({
      key: data.key,
      label: data.name,
    })),
  }));
}

export function changeLibrary(
  apis: readonly FakeZoteroApi[],
  input: unknown,
): { version: number } {
  const change = parseChange(input);
  const library = libraries(apis).find(
    ({ ref }) =>
      ref.type === change.library.type && ref.id === change.library.id,
  );
  if (!library)
    throw new Error(`No library ${change.library.type} ${change.library.id}`);
  return { version: applyChange(library, change) };
}

export async function requestLibraryChange(
  address: string,
  change: LibraryChange,
): Promise<{ version: number }> {
  const response = await fetch(new URL(LIBRARY_CHANGE_PATH, address), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<{ version: number }>;
}
