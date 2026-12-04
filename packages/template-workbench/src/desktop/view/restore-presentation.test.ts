import { expect, it } from "vitest";

import { restoredPresentation } from "./restore-presentation.ts";

import { WorkbenchDocumentController } from "#core/document/index.ts";

it("clamps a stale range, drops a removed property and ignores presentation for a different paper", () => {
  const controller = new WorkbenchDocumentController("Paper body");
  const context = JSON.stringify(["templates/paper.md", "PAPER001"]);
  const saved = {
    zotlitTemplateWorkbench: {
      context,
      selection: { slice: "advanced", range: { from: -8, to: 99999 } },
      selected: 55,
    },
  };
  expect(
    restoredPresentation(saved, controller, { context, version: 2 }),
  ).toMatchObject({
    selected: null,
    selection: { slice: "advanced", range: { from: 0, to: 10 } },
    restoreVersion: 3,
    reveal: { focus: false, scrollIntoView: false },
  });
  expect(
    restoredPresentation(saved, controller, {
      context: JSON.stringify(["templates/paper.md", "OTHER001"]),
      version: 2,
    }),
  ).toBeNull();
});
