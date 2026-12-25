import type { App } from "obsidian";

import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import type { PdfjsDataSource } from "@zotlit/pdf-reader";
import { PdfjsDataError } from "@zotlit/pdf-reader";
import type { PdfjsDataRefusal } from "@zotlit/pdf-reader";
import { readPdfjsPack } from "@zotlit/pdf-reader/obsidian";
import { RESOURCE_PACK_ID } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { refusalStatus } from "@zotlit/resource-pack/status.ts";

const REFUSALS = {
  "pack-absent": "pack-absent",
  "pack-outdated": "pack-outdated",
  "plugin-outdated": "reader-outdated",
  "pack-damaged": "pack-damaged",
} as const satisfies Record<
  Exclude<ReturnType<typeof refusalStatus>["kind"], "failed">,
  PdfjsDataRefusal
>;

/** The PDF.js data from the installed Resource Pack, read at the first PDF that the Reader opens. */
export function packPdfjsData(
  app: App,
  { readerId, pins }: { readonly readerId: string; readonly pins: PackPins },
): PdfjsDataSource {
  const refuse = (refusal: PdfjsDataRefusal, cause?: unknown) =>
    PdfjsDataError.make({
      refusal,
      page: showPluginPage(
        refusal === "reader-outdated" ? readerId : RESOURCE_PACK_ID,
      ),
      ...(cause === undefined ? {} : { cause }),
    });
  return {
    read: async () => {
      const dir = app.plugins.manifests[RESOURCE_PACK_ID]?.dir;
      if (!dir) throw refuse("pack-absent");
      const url = app.vault.adapter.getResourcePath(`${dir}/main.js`);
      const query = url.lastIndexOf("?");
      const read = await readPdfjsPack(
        query < 0 ? url : url.slice(0, query),
        pins,
      );
      if (read.ok) return read.data;
      const { kind } = refusalStatus(read.failure);
      throw refuse(
        kind === "failed" ? "pack-damaged" : REFUSALS[kind],
        read.failure,
      );
    },
    watch: (onChange) => {
      let seen = app.plugins.manifests[RESOURCE_PACK_ID];
      const ref = app.plugins.on("changed", () => {
        const next = app.plugins.manifests[RESOURCE_PACK_ID];
        if (next === seen) return;
        seen = next;
        onChange();
      });
      return () => app.plugins.offref(ref);
    },
  };
}
