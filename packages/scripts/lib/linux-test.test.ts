import { describe, expect, it } from "vitest";

import {
  linuxTestDockerArgs,
  linuxTestArgs,
  usesElectron,
} from "./linux-test.ts";

describe("linuxTestArgs", () => {
  const parse = (args: readonly string[]) =>
    linuxTestArgs(args).fail(false).parseSync();

  it("reads a package folder and its test files", () => {
    expect(
      parse(["packages/pdf-reader", "src/core/find/find.test.ts"]),
    ).toMatchObject({
      package: "packages/pdf-reader",
      files: ["src/core/find/find.test.ts"],
    });
  });

  it("drops a trailing slash and a leading ./ of the package folder", () => {
    expect(parse(["./packages/scripts/", "a.test.ts"])).toMatchObject({
      package: "packages/scripts",
      files: ["a.test.ts"],
    });
  });

  it("sends the package folder of a Windows shell to the Linux guest with forward slashes", () => {
    expect(
      parse([".\\packages\\pdf-reader\\", "src/core/find/find.test.ts"]),
    ).toMatchObject({
      package: "packages/pdf-reader",
      files: ["src/core/find/find.test.ts"],
    });
  });

  it.each([[["--help"]], [["packages/scripts", "-h"]]])(
    "gives help for %j",
    async (args) => {
      let printed = "";
      await linuxTestArgs([]).parse(args, {}, (_error, _argv, output) => {
        printed = output;
      });
      expect(printed).toContain("Exit codes:");
    },
  );

  it("refuses a call without a test file", () => {
    expect(() => parse([])).toThrow();
    expect(() => parse(["packages/scripts"])).toThrow();
  });

  it.each(["../other", "/abs/pkg", "..\\other", "C:\\pkg"])(
    "refuses the package folder %s outside the workspace",
    (folder) => {
      expect(() => parse([folder, "a.test.ts"])).toThrow(
        "is outside the workspace",
      );
    },
  );

  it("refuses an option, which the command does not pass to Vitest", () => {
    expect(() => parse(["packages/scripts", "a.test.ts", "-t", "x"])).toThrow();
  });
});

describe("usesElectron", () => {
  it("finds the Electron renderer helper import", () => {
    expect(
      usesElectron(
        'import { runInElectron, testElectron } from "@zotlit/electron-renderer";',
      ),
    ).toBe(true);
    expect(usesElectron('import { x } from "./electron-renderer.ts";')).toBe(
      true,
    );
  });

  it("is false for a plain Node test", () => {
    expect(usesElectron('import { it } from "vitest";')).toBe(false);
  });
});

describe("linuxTestDockerArgs", () => {
  const base = {
    image: "zotlit-e2e:abc",
    arch: "arm64",
    uid: 501,
    gid: 20,
    workspaceRoot: "/repo",
    pkg: "packages/pdf-reader",
    files: ["src/core/find/find.test.ts"],
    name: "zotlit-test-linux-1",
  };

  it("mounts the worktree read-only, keeps the guest tree and the pnpm store in named volumes, and passes the files", () => {
    const args = linuxTestDockerArgs({ ...base, electron: false });
    expect(args.slice(0, 3)).toEqual(["run", "--rm", "--init"]);
    expect(args).toContain("--interactive");
    expect(args).toEqual(
      expect.arrayContaining([
        "--user",
        "501:20",
        "--mount",
        "type=bind,source=/repo,target=/source,readonly",
        "type=volume,source=zotlit-test-linux-arm64-u501,target=/workspace/worktree",
        "type=volume,source=zotlit-e2e-pnpm-arm64-u501,target=/pnpm-store",
        "--entrypoint",
        "bash",
        "ZOTLIT_LINUX_TEST_PACKAGE=packages/pdf-reader",
        "ZOTLIT_LINUX_TEST_ELECTRON=0",
        "NO_COLOR=1",
      ]),
    );
    const image = args.indexOf("zotlit-e2e:abc");
    expect(args[image + 1]).toBe("-c");
    expect(args.slice(image + 3)).toEqual([
      "linux-test",
      "src/core/find/find.test.ts",
    ]);
  });

  it("asks the guest for Electron and a display for a renderer test", () => {
    expect(linuxTestDockerArgs({ ...base, electron: true })).toContain(
      "ZOTLIT_LINUX_TEST_ELECTRON=1",
    );
  });
});
