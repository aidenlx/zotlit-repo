import { describe, expect, it } from "@effect/vitest";
import { DateTime } from "effect";

import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { dataSize, otherFolderWords } from "./settings-rows.ts";
import { formatSyncTime } from "./status.ts";
import type { StoredReplicaFolder } from "./stored-replica.ts";

const CHANGED = DateTime.makeUnsafe("2026-09-03T10:30:00Z");

const folder = (holds: StoredReplicaFolder["holds"]): StoredReplicaFolder => ({
  id: "removedvault0001",
  holds,
  bytes: 0,
  changed: CHANGED,
});

const detail = m.settings_online_data_folder_desc({
  size: new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: "kilobyte",
    maximumFractionDigits: 1,
  }).format(0),
  changed: formatSyncTime(toInstant(CHANGED)),
});

describe("dataSize", () => {
  it("shows sizes in decimal units, 1 GB as 10^9 bytes", () => {
    expect([2e9, 1_073_741_824, 340e6, 1500].map(dataSize)).toEqual([
      "2 GB",
      "1.1 GB",
      "340 MB",
      "1.5 kB",
    ]);
  });
});

describe("otherFolderWords", () => {
  it("names the search index of the local Zotero database for a removed vault's folder that holds only that index", () => {
    expect(otherFolderWords("gone-vaults", folder("search-index"))).toEqual({
      desc: m.settings_online_data_folder_index({ detail }),
      title: m.modal_online_data_remove_index_title({ id: "removedvault0001" }),
      content: m.modal_online_data_remove_index_content(),
    });
  });

  it.each([
    ["gone-vaults", m.modal_online_data_remove_gone_content()],
    ["other-folders", m.modal_online_data_remove_shared_content()],
  ] as const)(
    "names the online library data for a folder with a replica in the scope %s",
    (scope, content) => {
      expect(otherFolderWords(scope, folder("library"))).toEqual({
        desc: detail,
        title: m.modal_online_data_remove_title({ id: "removedvault0001" }),
        content,
      });
    },
  );
});
