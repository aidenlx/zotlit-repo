// @vitest-environment happy-dom
import { expect, it } from "vitest";

import { LinkManifest } from "./manifest.ts";

it("lists one actionable note when the plan has one ready entry", () => {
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
  expect(parent.querySelectorAll("li")).toHaveLength(1);
  expect(manifest.counts.actionable).toBe(1);
});
