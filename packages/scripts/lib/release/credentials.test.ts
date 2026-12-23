import { Redacted } from "effect";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $ } from "zx";

import {
  githubTokenConfig,
  processEnv,
  takeOidcRequestToken,
  takeReleaseRepoToken,
} from "./credentials.ts";
import { makeOutward } from "./outward.ts";
import { gitConfigEnv } from "./publish-repo.ts";

const SECRET = "made-up-release-token";
const token = Redacted.make(SECRET);

describe("a release credential", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "release-credential-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("reaches the command in its environment, and no printed line holds it", async () => {
    const said: string[] = [];
    const outward = makeOutward({
      dryRun: false,
      say: (line) => said.push(line),
    });
    const seen = join(dir, "seen");

    await outward.run({
      command: [
        process.execPath,
        "-e",
        "require('node:fs').writeFileSync(process.argv[1], process.env.GH_TOKEN)",
        seen,
      ],
      env: { GH_TOKEN: token },
    });

    expect(await readFile(seen, "utf8")).toBe(SECRET);
    expect(said.join("\n")).toContain("GH_TOKEN=…");
    expect([...said, ...outward.commands].join("\n")).not.toContain(SECRET);
  });

  it("reaches Git as the authorization header of github.com", async () => {
    const { stdout } = await $({
      quiet: true,
      env: processEnv(gitConfigEnv(githubTokenConfig(token))),
    })`git config --get http.https://github.com/.extraheader`;

    expect(stdout.trim()).toBe(
      `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${SECRET}`).toString("base64")}`,
    );
  });

  it.each([
    { name: "RELEASE_REPO_TOKEN", take: takeReleaseRepoToken },
    { name: "ACTIONS_ID_TOKEN_REQUEST_TOKEN", take: takeOidcRequestToken },
  ])(
    "leaves the environment when the script takes $name, so no other command inherits it",
    async ({ name, take }) => {
      vi.stubEnv(name, SECRET);
      try {
        const taken = take();
        const { stdout } = await $({
          quiet: true,
        })`printenv ${name} || echo absent`;

        expect(taken && Redacted.value(taken)).toBe(SECRET);
        expect(stdout.trim()).toBe("absent");
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("is missing when the variable is absent or empty", () => {
    try {
      vi.stubEnv("RELEASE_REPO_TOKEN", undefined);
      const absent = takeReleaseRepoToken();
      vi.stubEnv("RELEASE_REPO_TOKEN", "");
      const empty = takeReleaseRepoToken();

      expect({ absent, empty }).toEqual({
        absent: undefined,
        empty: undefined,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is <redacted> in the arguments of a command", async () => {
    const { stdout } = await $({ quiet: true })`echo ${token}`;
    expect(stdout.trim()).toBe("<redacted>");
  });
});
