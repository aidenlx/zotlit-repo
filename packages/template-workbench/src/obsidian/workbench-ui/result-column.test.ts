import { expect, it } from "vitest";

import { previewFilename } from "./result-column.tsx";

import { emptyRender, renderIdentity } from "#core/render/index.ts";

it("keeps the preview of the updated section beside a diagnostic when an update writes no managed section", () => {
  const result = {
    ...emptyRender(
      renderIdentity({ source: "", snapshot: null, mode: "update" }),
    ),
    filename: "Better figures",
    creationBody: "Personal introduction.",
    diagnostics: [
      { code: "javascript-templates-off", part: "properties", position: 1 },
    ],
  } as const;
  const reading = {
    result,
    mode: "note",
    staleReason: null,
    showManaged: true,
  } as const;

  expect(previewFilename(reading)).toBe("Better figures");
});
