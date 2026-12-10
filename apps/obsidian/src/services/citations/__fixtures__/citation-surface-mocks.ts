
import { regex } from "@zotlit/config/regex";
import type { CslItemData } from "@zotlit/db";

import type { SeededWork } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

export const exportRun = {
  referencesStyleId: null as string | null,
  destination: "",
  override: undefined as string | null | undefined,
};

export function answerExportModal(
  _app: unknown,
  options: { referencesStyleId: string | null },
  resolve: (choices: { format: "html"; styleId: string | null; destination: string }) => void,
): { close(): void } {
  exportRun.referencesStyleId = options.referencesStyleId;
  resolve({
    format: "html",
    styleId: exportRun.override === undefined ? options.referencesStyleId : exportRun.override,
    destination: exportRun.destination,
  });
  return { close() {} };
}

export interface CitedWork {
  work: SeededWork;
  csl: CslItemData;
}

export const citedWorks = new Map<string, CitedWork>();

const LOCAL_API_ITEMS = regex("^/api/(?:users/0|groups/(\\d+))/items$");

export const answerZotero: typeof globalThis.fetch = (input) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const library = LOCAL_API_ITEMS.exec(url.pathname);
  if (!library) return Promise.resolve(new Response("", { status: 404 }));
  const groupID = library[1] ? Number(library[1]) : null;
  const held = (url.searchParams.get("itemKey") ?? "")
    .split(",")
    .flatMap((key) => {
      const cited = citedWorks.get(formatIndexedKey(key, groupID));
      return cited
        ? [
            {
              key,
              library:
                groupID === null
                  ? { type: "user", id: 0 }
                  : { type: "group", id: groupID },
              csljson: JSON.stringify([cited.csl]),
            },
          ]
        : [];
    });
  return Promise.resolve(Response.json(held));
};

export function resetCitationSurfaceMocks(): void {
  exportRun.referencesStyleId = null;
  exportRun.destination = "";
  exportRun.override = undefined;
  citedWorks.clear();
}
