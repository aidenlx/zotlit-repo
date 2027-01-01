import { vi } from "vitest";

const CITATION_WITH_LAYOUT = {
  localName: "citation",
  children: [{ localName: "layout" }],
};

export function stubEveryStyleStandalone(): () => void {
  vi.stubGlobal(
    "DOMParser",
    class {
      parseFromString() {
        return {
          getElementsByTagName: () => [],
          documentElement: { localName: "style", children: [CITATION_WITH_LAYOUT] },
        };
      }
    },
  );
  return () => vi.unstubAllGlobals();
}
