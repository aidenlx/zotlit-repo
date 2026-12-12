import { expect, it } from "vitest";

import { prefCallsWithoutGlobalFlag } from "./zotero-pref-flag.ts";

it.each([
  'Zotero.Prefs.get("extensions.zotlit.notify")',
  'Zotero.Prefs.get("extensions.zotlit.notify", false)',
  'await (async () => Zotero.Prefs.set("extensions.zotlit.notify", true))()',
  "Zotero.Prefs.clear(`extensions.zotlit.${name}`)",
  'globalThis.Zotero.Prefs.registerObserver("extensions.zotlit.notify", () => {})',
  'const { Prefs } = Zotero; Prefs.get("extensions.zotlit.notify")',
])("refuses %s", (expression) => {
  expect(prefCallsWithoutGlobalFlag(expression)).toHaveLength(1);
});

it.each([
  'Zotero.Prefs.get("extensions.zotlit.notify", true)',
  'Zotero.Prefs.set("extensions.zotlit.notify", true, true)',
  'Zotero.Prefs.get("sync.storage.enabled")',
  'Services.prefs.getBoolPref("extensions.zotlit.notify")',
  "Zotero.version",
])("passes %s", (expression) => {
  expect(prefCallsWithoutGlobalFlag(expression)).toEqual([]);
});
