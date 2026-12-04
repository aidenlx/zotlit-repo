// @vitest-environment happy-dom
import { expect, it } from "vitest";

import { LinkManifest } from "./manifest.ts";

it("names the path of a note ready to link once in its row", () => {
  const path = "Reading notes/@rougier2014.md";
  const manifest = new LinkManifest({
    plan: {
      ready: [
        {
          path,
          clue: { source: "filename", citekey: "rougier2014" },
          indexedKey: "RUGR2014",
        },
      ],
      linked: [],
      ambiguous: [],
      missing: [],
      taken: [],
      shared: [],
    },
    titles: new Map([["RUGR2014", "Ten Simple Rules for Better Figures"]]),
  });
  const parent = document.createElement("div");
  manifest.renderList(parent);
  const row = parent.querySelector("li")!;
  expect(row.textContent.split(path)).toHaveLength(2);
  expect(row.textContent).toContain("Ten Simple Rules for Better Figures");
});
