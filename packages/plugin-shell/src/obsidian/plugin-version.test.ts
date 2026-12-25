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

it.each([
  ["2.3.0-beta.9", "2.3.0-beta.10"],
  ["2.3.0-1", "2.3.0-beta"],
  ["2.3.0-beta", "2.3.0-beta.1"],
  ["2.3.0-alpha.2", "2.3.0-beta.1"],
  ["2.9.9", "2.10.0"],
  ["1.99.99", "2.0.0"],
])("orders %s before %s", (lower, higher) => {
  expect(versionCheck(release(lower), higher).kind).toBe("older");
  expect(versionCheck(release(higher), lower).kind).toBe("newer");
});

it.each(["2.02.0", "2.2.7-", "2.2.7-beta..1", "2.2.7.1", "2.2.x"])(
  "starts a build whose manifest names the version %s that does not parse",
  (manifest) => {
    expect(versionCheck(release("2.2.6"), manifest).kind).toBe("unknown");
  },
);
