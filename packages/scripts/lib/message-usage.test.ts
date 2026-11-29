import { describe, expect, it } from "vitest";

import {
  compareWithBaseline,
  messageKeys,
  unusedMessageKeys,
} from "./message-usage.ts";

const keys = messageKeys({
  $schema: "https://inlang.com/schema/inlang-message-format",
  query_view_filter: "Filter",
  query_view_filter_error: "The filter has an error.",
  workbench_problems_count: [{ match: {}, declarations: [] }],
  zotero: { menu_item_open: { label: "Open" }, prefs_pane_label: "ZotLit" },
});

const facade = 'import * as m from "@zotlit/plugin-messages/messages.ts";\n';

describe("unusedMessageKeys", () => {
  it("reads a key that the code looks up by name or passes as a string", () => {
    expect(
      unusedMessageKeys(keys, [
        {
          path: "a.ts",
          text: `${facade}m.query_view_filter_error(); m.workbench_problems_count({ count })`,
        },
        {
          path: "b.tsx",
          text: `${facade}(m["zotero.prefs_pane_label"] as () => string)(); <i aria-label={host.t("query_view_filter")} />`,
        },
      ]),
    ).toEqual(["zotero.menu_item_open"]);
  });

  it("skips a key that only a comment or a longer string names", () => {
    expect(
      unusedMessageKeys(keys, [
        {
          path: "a.ts",
          text: `${facade}// m.query_view_filter()\nconst note = "Read query_view_filter_error first";\n/* zotlit-menu-item-open */`,
        },
      ]),
    ).toEqual([
      "query_view_filter",
      "query_view_filter_error",
      "workbench_problems_count",
      "zotero.menu_item_open",
      "zotero.prefs_pane_label",
    ]);
  });

  it("reads Companion copy by its Fluent ID", () => {
    expect(
      unusedMessageKeys(keys, [
        {
          path: "prefs.xhtml",
          text: '<menuitem data-l10n-id="zotlit-menu-item-open" />',
        },
      ]),
    ).toContain("query_view_filter");
    expect(
      unusedMessageKeys(keys, [
        {
          path: "menu.ts",
          text: 'document.l10n.setAttributes(el, "zotlit-menu-item-open")',
        },
      ]),
    ).not.toContain("zotero.menu_item_open");
  });
});

describe("compareWithBaseline", () => {
  it("names new, read-again, and removed keys", () => {
    expect(
      compareWithBaseline(
        ["query_view_filter"],
        ["query_view_filter_error", "settings_retired"],
        keys,
      ),
    ).toEqual({
      added: ["query_view_filter"],
      used: ["query_view_filter_error"],
      gone: ["settings_retired"],
    });
  });
});
