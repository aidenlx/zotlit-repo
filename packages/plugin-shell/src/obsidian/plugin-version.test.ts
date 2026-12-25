import { expect, it } from "vitest";

import { versionCheck } from "./plugin-version.ts";

it.each([
  [{ version: "2.2.7", development: false }, "2.2.7", { kind: "match" }],
  [
    { version: "2.2.6", development: false },
    "2.2.7",
    { kind: "mismatch", running: "2.2.6", manifest: "2.2.7" },
  ],
  [
    { version: "2.3.0-beta.1", development: false },
    "2.3.0-beta.0",
    { kind: "mismatch", running: "2.3.0-beta.1", manifest: "2.3.0-beta.0" },
  ],
  [
    { version: "2.2.6", development: true },
    "2.2.7-dev",
    { kind: "development" },
  ],
] as const)("checks build %j against manifest %s", (build, manifest, check) => {
  expect(versionCheck(build, manifest)).toEqual(check);
});
