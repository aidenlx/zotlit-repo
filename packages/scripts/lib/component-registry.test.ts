import { describe, expect, it } from "vitest";

import { listsComponent } from "./component-registry.ts";

const registry = JSON.stringify({
  items: [
    {
      name: "button",
      description: 'Replaces "src/components/old-button.tsx".',
      files: [
        { path: "src/components/button.tsx", type: "registry:ui" },
        {
          path: "src/components/button.css",
          target: "src/components/icon-button.tsx",
        },
      ],
    },
  ],
});

describe("listsComponent", () => {
  it("reads the file paths of the registry items", () => {
    expect(listsComponent(registry, "src/components/button.tsx")).toBe(true);
    expect(listsComponent(registry, "src/components/old-button.tsx")).toBe(
      false,
    );
    expect(listsComponent(registry, "src/components/icon-button.tsx")).toBe(
      false,
    );
  });
});
