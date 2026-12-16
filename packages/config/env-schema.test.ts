import assert from "node:assert/strict";
import { it } from "node:test";

import { envNames } from "./env-schema.ts";

it("takes an item as a secret unless it is @sensitive=false", () => {
  assert.deepEqual(
    envNames(
      "# @defaultSensitive=true\n# ---\nTOKEN=\n# @sensitive=false\nLINE=\n",
    ),
    { envSecrets: ["TOKEN"], envPublic: ["LINE"] },
  );
  assert.deepEqual(envNames("TOKEN=\n"), {
    envSecrets: ["TOKEN"],
    envPublic: [],
  });
});

it("follows @defaultSensitive=false and a bare @sensitive", () => {
  assert.deepEqual(
    envNames("# @defaultSensitive=false\n# ---\nLINE=\n# @sensitive\nTOKEN=\n"),
    { envSecrets: ["TOKEN"], envPublic: ["LINE"] },
  );
});

it("refuses a sensitivity that depends on the environment", () => {
  assert.throws(
    () => envNames("# @sensitive=forEnv(production)\nTOKEN=\n"),
    /@sensitive in \.env\.schema as true or false/u,
  );
});
