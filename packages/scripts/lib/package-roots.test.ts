import { dirname } from "node:path";
import { expect, it } from "vitest";

import { getPackageRoot } from "./package-roots.ts";

it("gives the package folder in the form of the caller's path", () => {
  expect(getPackageRoot(import.meta.filename)).toBe(
    dirname(import.meta.dirname),
  );
});
