import { expect, it } from "vitest";

import { inlineHandlerErrors } from "./vite-prefs-plugin.ts";

it("refuses each inline handler of the pane markup, and nothing else", () => {
  const handlers = (markup: string) =>
    inlineHandlerErrors(markup, "addon/prefs.xhtml").map(
      (error) => error.trim().split("=")[0],
    );

  expect(
    handlers(`<groupbox id="a"
      onload="start()"><button data-l10n-id="b" oncommand = 'run()' /></groupbox>`),
  ).toEqual(["addon/prefs.xhtml: onload", "addon/prefs.xhtml: oncommand"]);
  expect(
    handlers(`<html:div id="on" data-only="x" class="on"></html:div>`),
  ).toEqual([]);
});
