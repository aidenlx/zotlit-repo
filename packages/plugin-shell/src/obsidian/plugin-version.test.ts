import { expect, it } from "vitest";

import { versionCheck } from "./plugin-version.ts";

const release = (version: string) => ({ version, development: false });

it.each([
  [release("2.2.7"), "2.2.7", { kind: "match" }],
  [
    release("2.2.6"),
    "2.2.7",
    { kind: "older", running: "2.2.6", manifest: "2.2.7" },
  ],
  [release("2.2.7"), "2.2.6", { kind: "newer" }],
  [
    release("2.3.0-beta.1"),
    "2.3.0",
    { kind: "older", running: "2.3.0-beta.1", manifest: "2.3.0" },
  ],
  [release("2.3.0"), "2.3.0-beta.1", { kind: "newer" }],
  [
    release("2.3.0"),
    "2.3.1",
    { kind: "older", running: "2.3.0", manifest: "2.3.1" },
  ],
  [
    release("2.3.0-beta.1"),
    "2.3.0-beta.2",
    { kind: "older", running: "2.3.0-beta.1", manifest: "2.3.0-beta.2" },
  ],
  [release("2.3.0-beta.2"), "2.3.0-beta.1", { kind: "newer" }],
  [release("2.2.6"), "2.2", { kind: "unknown" }],
  [release("2.2.6"), "", { kind: "unknown" }],
  [
    { version: "2.2.6", development: true },
    "2.2.7-dev",
    { kind: "development" },
  ],
] as const)("checks build %j against manifest %s", (build, manifest, check) => {
  expect(versionCheck(build, manifest)).toEqual(check);
});
