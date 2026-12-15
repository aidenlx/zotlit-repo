import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import type { GitRepos } from "./__fixtures__/git-repos.ts";
import { git, makeGitRepos } from "./__fixtures__/git-repos.ts";
import type { DriftRun, VendoredSource } from "./vendor-upstream.ts";
import {
  checkoutDir,
  checkVendoredDrift,
  checkVendoredTrees,
  daySuffixes,
  extractCheckoutPaths,
  installVendoredTree,
  readPropertiesValue,
  resolveCheckoutCommit,
  vendoredSourcePaths,
} from "./vendor-upstream.ts";

const exec = promisify(execFile);
const KEY = "date.daySuffixes";
const work: string[] = [];

async function directory(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "zotlit-vendor-test-"));
  work.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

afterEach(async () => {
  for (const root of work.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("readPropertiesValue", () => {
  it("reads the value of a key with or without spaces around the separator", () => {
    expect(readPropertiesValue(`a=1\n${KEY}=er, , ,\n`, KEY, "fr")).toBe(
      "er, , ,",
    );
    expect(
      readPropertiesValue(`${KEY}     = st, nd, rd, th\r\n`, KEY, "en"),
    ).toBe("st, nd, rd, th");
    expect(readPropertiesValue(`${KEY}: ., ., ., .`, KEY, "de")).toBe(
      "., ., ., .",
    );
  });

  it("fails on a value continued on the next line", () => {
    expect(() =>
      readPropertiesValue(`${KEY}=st, nd,\\\n  rd, th`, KEY, "xx"),
    ).toThrow(/backslash/);
  });

  it("fails on an escape such as \\u", () => {
    expect(() =>
      readPropertiesValue(`${KEY}=\\u65e5, \\u65e5`, KEY, "xx"),
    ).toThrow(/backslash/);
  });

  it("counts a key only at the start of a logical line, not inside a continued value or after a comment", () => {
    expect(
      readPropertiesValue(
        `other=one, \\\n  ${KEY}=not a key\n${KEY}=st, nd, rd, th`,
        KEY,
        "xx",
      ),
    ).toBe("st, nd, rd, th");
    expect(() =>
      readPropertiesValue(`other=one, \\\n  ${KEY}=not a key`, KEY, "xx"),
    ).toThrow(/no /);
    expect(readPropertiesValue(`# note \\\n${KEY}=er`, KEY, "fr")).toBe("er");
    expect(readPropertiesValue(`path=C:\\\\\n${KEY}=er`, KEY, "fr")).toBe("er");
  });

  it("fails on a key that the file holds twice, and on a missing key", () => {
    expect(() => readPropertiesValue(`${KEY}=a\n${KEY}=b`, KEY, "xx")).toThrow(
      /more than one/,
    );
    expect(() => readPropertiesValue("a=1", KEY, "xx")).toThrow(/no /);
  });
});

describe("installVendoredTree", () => {
  const source = (
    build: (tree: string) => Promise<string>,
  ): VendoredSource => ({
    repository: "zotero/zotero",
    dest: "unused",
    paths: ["data.txt"],
    extracts: { "day-suffixes.json": { source: "the day suffixes", build } },
    next: "",
  });

  it("copies the paths, writes each extract and the provenance", async () => {
    const tree = await directory({
      "data.txt": "new",
      "chrome/locale/en-US/zotero/zotero.properties": `${KEY}=st, nd, rd, th`,
    });
    const dest = await directory({ "data.txt": "old" });
    await installVendoredTree({
      source: source(daySuffixes),
      tree,
      dest,
      commit: "b".repeat(40),
    });
    expect(await readFile(join(dest, "data.txt"), "utf8")).toBe("new");
    expect(
      JSON.parse(await readFile(join(dest, "day-suffixes.json"), "utf8")),
    ).toEqual({ "en-US": "st, nd, rd, th" });
    expect(
      JSON.parse(await readFile(join(dest, "provenance.json"), "utf8")),
    ).toMatchObject({
      commit: "b".repeat(40),
      extracts: { "day-suffixes.json": "the day suffixes" },
    });
  });

  it("copies each file of renames to its other path, and records both paths", async () => {
    const tree = await directory({
      "data.txt": "new",
      "core/machine.ts": "machine\n",
    });
    const dest = await directory({ "own/machine.ts": "old\n" });
    await installVendoredTree({
      source: {
        repository: "owner/lib",
        dest: "unused",
        paths: ["data.txt"],
        renames: { "core/machine.ts": "own/machine.ts" },
        next: "",
      },
      tree,
      dest,
      commit: "b".repeat(40),
    });
    expect(await readFile(join(dest, "own/machine.ts"), "utf8")).toBe(
      "machine\n",
    );
    expect((await readdir(dest)).toSorted()).toEqual([
      "data.txt",
      "own",
      "provenance.json",
    ]);
    expect(
      JSON.parse(await readFile(join(dest, "provenance.json"), "utf8")),
    ).toEqual({
      repository: "https://github.com/owner/lib",
      commit: "b".repeat(40),
      paths: ["data.txt"],
      renames: { "core/machine.ts": "own/machine.ts" },
      sha256: {
        "data.txt": sha256("new"),
        "own/machine.ts": sha256("machine\n"),
      },
    });
  });

  it("changes nothing in the destination when an extract fails", async () => {
    const tree = await directory({
      "data.txt": "new",
      "chrome/locale/en-US/zotero/zotero.properties": "date.renamed=st",
    });
    const files = {
      "data.txt": "old",
      "day-suffixes.json": "{}\n",
      "provenance.json": `{"commit":"${"a".repeat(40)}"}\n`,
    };
    const dest = await directory(files);
    await expect(
      installVendoredTree({
        source: source(daySuffixes),
        tree,
        dest,
        commit: "b".repeat(40),
      }),
    ).rejects.toThrow(/no date.daySuffixes entry/);
    for (const [path, content] of Object.entries(files)) {
      expect(await readFile(join(dest, path), "utf8")).toBe(content);
    }
  });
});

describe("a source in a local checkout", () => {
  const paths = ["contract/src", "contract/LICENSE"];
  let repos: GitRepos | undefined;

  async function checkout(): Promise<{ cwd: string; commit: string }> {
    repos = await makeGitRepos();
    const cwd = await repos.clone("cloud");
    await mkdir(join(cwd, "contract/src"), { recursive: true });
    await repos.commit(cwd, "contract/LICENSE", { text: "MIT\n" });
    await repos.commit(cwd, "contract/package.json", { text: "{}\n" });
    const commit = await repos.commit(cwd, "contract/src/api.ts", {
      text: "committed\n",
    });
    return { cwd, commit };
  }

  afterEach(async () => {
    await repos?.dispose();
    repos = undefined;
  });

  it("refuses a checkout with a changed or untracked file under the vendored paths", async () => {
    const { cwd } = await checkout();
    const dest = await directory({});
    await writeFile(join(cwd, "contract/src/api.ts"), "edited\n");
    await expect(
      resolveCheckoutCommit({ checkout: cwd, ref: "HEAD", paths, dest }),
    ).rejects.toThrow(/uncommitted changes[^]*contract\/src\/api\.ts/);
    await git(cwd, "checkout", "--", "contract/src/api.ts");
    await writeFile(join(cwd, "contract/src/new.ts"), "untracked\n");
    await expect(
      resolveCheckoutCommit({ checkout: cwd, ref: "HEAD", paths, dest }),
    ).rejects.toThrow(/uncommitted changes[^]*contract\/src\/new\.ts/);
  });

  it("refuses a checkout with a change of a file of renames", async () => {
    const { cwd } = await checkout();
    await writeFile(join(cwd, "contract/package.json"), '{"edited":true}\n');
    await expect(
      resolveCheckoutCommit({
        checkout: cwd,
        ref: "HEAD",
        paths: vendoredSourcePaths({
          paths,
          renames: { "contract/package.json": "own/package.json" },
        }),
        dest: await directory({}),
      }),
    ).rejects.toThrow(/uncommitted changes[^]*contract\/package\.json/);
  });

  it("resolves the ref to its commit, with a change outside the vendored paths", async () => {
    const { cwd, commit } = await checkout();
    await writeFile(join(cwd, "contract/package.json"), '{"edited":true}\n');
    expect(
      await resolveCheckoutCommit({
        checkout: cwd,
        ref: "HEAD",
        paths,
        dest: await directory({}),
      }),
    ).toBe(commit);
  });

  it("refuses a commit that is older than the copy, so a refresh does not move the copy back", async () => {
    const { cwd, commit } = await checkout();
    const dest = await directory({
      "provenance.json": JSON.stringify({ commit, paths, sha256: {} }),
    });
    await expect(
      resolveCheckoutCommit({ checkout: cwd, ref: "HEAD~1", paths, dest }),
    ).rejects.toThrow(
      /older than the copy[^]*Update the checkout, for example git -C/,
    );
    expect(
      await resolveCheckoutCommit({ checkout: cwd, ref: "HEAD", paths, dest }),
    ).toBe(commit);
  });

  it("copies the vendored paths as the commit holds them, and records the commit", async () => {
    const { cwd, commit } = await checkout();
    await repos!.commit(cwd, "contract/src/api.ts", { text: "later\n" });
    const work = await directory({});
    const tree = join(work, "tree");
    await mkdir(tree);
    await extractCheckoutPaths({ checkout: cwd, commit, paths, tree });
    const dest = await directory({});
    await installVendoredTree({
      source: {
        repository: "owner/cloud",
        checkout: "cloud",
        dest: "unused",
        paths,
        next: "",
      },
      tree,
      dest,
      commit,
    });
    expect(await readFile(join(dest, "contract/src/api.ts"), "utf8")).toBe(
      "committed\n",
    );
    expect(await readFile(join(dest, "contract/LICENSE"), "utf8")).toBe(
      "MIT\n",
    );
    expect((await readdir(join(dest, "contract"))).toSorted()).toEqual([
      "LICENSE",
      "src",
    ]);
    expect(
      JSON.parse(await readFile(join(dest, "provenance.json"), "utf8")),
    ).toEqual({
      repository: "https://github.com/owner/cloud",
      commit,
      paths,
      sha256: {
        "contract/LICENSE": sha256("MIT\n"),
        "contract/src/api.ts": sha256("committed\n"),
      },
    });
  });
});

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("checkVendoredTrees", () => {
  const sources = {
    lib: {
      repository: "owner/lib",
      dest: "packages/x/vendor",
      paths: ["lib", "LICENSE"],
      next: "",
    },
  } satisfies Record<string, VendoredSource>;
  let repos: GitRepos | undefined;

  afterEach(async () => {
    await repos?.dispose();
    repos = undefined;
  });

  async function workspace(
    source: VendoredSource = sources.lib,
  ): Promise<{ cwd: string; dest: string }> {
    repos = await makeGitRepos();
    const cwd = await repos.clone("workspace");
    const tree = await directory({
      "lib/a.js": "a\n",
      "lib/deep/b.js": "b\n",
      LICENSE: "MIT\n",
    });
    const dest = join(cwd, "packages/x/vendor");
    await mkdir(dest, { recursive: true });
    await installVendoredTree({
      source,
      tree,
      dest,
      commit: "c".repeat(40),
    });
    await git(cwd, "add", "-A");
    return { cwd, dest };
  }

  it("passes when each vendored file is as the provenance commit has it", async () => {
    const { cwd } = await workspace();
    await expect(checkVendoredTrees(cwd, sources)).resolves.toBeUndefined();
  });

  it("names each changed, added and missing file of a vendored tree", async () => {
    const { cwd, dest } = await workspace();
    await writeFile(join(dest, "lib/a.js"), "patched\n");
    await writeFile(join(dest, "lib/deep/c.js"), "c\n");
    await rm(join(dest, "LICENSE"));
    const failure = checkVendoredTrees(cwd, sources);
    await expect(failure).rejects.toThrow(
      /packages\/x\/vendor differs from https:\/\/github.com\/owner\/lib at c{40}:\n {2}missing LICENSE\n {2}changed lib\/a.js\n {2}added {3}lib\/deep\/c.js/,
    );
    await expect(failure).rejects.toThrow(
      /vendor-upstream.ts <source> <commit>/,
    );
  });

  it("names each changed, added and missing file of renames at its path in the copy", async () => {
    const renames = {
      "lib/a.js": "own/a.js",
      "lib/deep/b.js": "own/b.js",
    };
    const { cwd, dest } = await workspace({
      ...sources.lib,
      paths: ["LICENSE"],
      renames,
    });
    await expect(checkVendoredTrees(cwd, sources)).resolves.toBeUndefined();
    await writeFile(join(dest, "own/a.js"), "patched\n");
    await rm(join(dest, "own/b.js"));
    await writeFile(join(dest, "own/c.js"), "c\n");
    const record = join(dest, "provenance.json");
    await writeFile(
      record,
      JSON.stringify({
        ...JSON.parse(await readFile(record, "utf8")),
        renames: { ...renames, "lib/c.js": "own/c.js" },
      }),
    );
    await expect(checkVendoredTrees(cwd, sources)).rejects.toThrow(
      /differs from [^\n]*:\n {2}changed own\/a.js\n {2}missing own\/b.js\n {2}added {3}own\/c.js\n/,
    );
  });

  it("fails on a vendored tree whose provenance records no hashes", async () => {
    const { cwd, dest } = await workspace();
    await writeFile(
      join(dest, "provenance.json"),
      JSON.stringify({ commit: "c".repeat(40), paths: ["lib"] }),
    );
    await expect(checkVendoredTrees(cwd, sources)).rejects.toThrow(
      /packages\/x\/vendor\/provenance.json records no sha256/,
    );
  });

  it("names the vendored tree whose provenance.json is deleted", async () => {
    const { cwd, dest } = await workspace();
    await rm(join(dest, "provenance.json"));
    await expect(checkVendoredTrees(cwd, sources)).rejects.toThrow(
      /packages\/x\/vendor\/provenance.json is missing, so the vendored tree packages\/x\/vendor has no check/,
    );
  });

  it("fails on a provenance.json in the folder of a source that is not a copy record", async () => {
    const { cwd, dest } = await workspace();
    await writeFile(
      join(dest, "provenance.json"),
      JSON.stringify({ repository: "https://github.com/owner/lib" }),
    );
    await expect(checkVendoredTrees(cwd, sources)).rejects.toThrow(
      "packages/x/vendor/provenance.json has no commit or no list of paths, so it is not a copy record of lib. Write it again with node packages/scripts/scripts/vendor-upstream.ts lib.",
    );
  });

  it("leaves out a provenance.json of a port, which lists no vendored paths", async () => {
    const { cwd } = await workspace();
    await mkdir(join(cwd, "packages/y"), { recursive: true });
    await writeFile(
      join(cwd, "packages/y/provenance.json"),
      JSON.stringify({
        repository: "https://example.com",
        files: { "a.ts": "a.ts" },
      }),
    );
    await git(cwd, "add", "-A");
    await expect(checkVendoredTrees(cwd, sources)).resolves.toBeUndefined();
  });
});

describe("drift of a copy from a checkout", () => {
  const source: VendoredSource = {
    repository: "owner/cloud",
    checkout: "zotlit-cloud",
    dest: "packages/cloud/vendor",
    paths: ["contract/LICENSE", "contract/src"],
    follows: {
      "contract/ir.ts": { file: "src/ir.ts", change: "Local types." },
    },
    next: "",
  };
  let repos: GitRepos | undefined;

  afterEach(async () => {
    await repos?.dispose();
    repos = undefined;
  });

  const hour = (hours: number): number =>
    Temporal.Instant.from("2026-12-01T00:00:00Z").epochMilliseconds +
    hours * 3_600_000;

  async function commitAt(
    cwd: string,
    file: string,
    { hours, text }: { readonly hours: number; readonly text?: string },
  ): Promise<string> {
    if (text === undefined) await git(cwd, "rm", "-q", file);
    else {
      await writeFile(join(cwd, file), text);
      await git(cwd, "add", file);
    }
    const date = Temporal.Instant.fromEpochMilliseconds(hour(hours)).toString();
    await exec("git", ["commit", "-q", "-m", `change ${file}`], {
      cwd,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
    return await git(cwd, "rev-parse", "HEAD");
  }

  async function copy(
    {
      root,
      cloud,
      commit,
    }: {
      readonly root: string;
      readonly cloud: string;
      readonly commit: string;
    },
    sources: readonly VendoredSource[] = [source],
  ): Promise<void> {
    const tree = join(await directory({}), "tree");
    await mkdir(tree);
    await extractCheckoutPaths({
      checkout: cloud,
      commit,
      paths: [...source.paths, "contract/ir.ts"],
      tree,
    });
    for (const each of sources) {
      const dest = join(root, each.dest);
      await mkdir(dest, { recursive: true });
      await installVendoredTree({ source: each, tree, dest, commit });
    }
    await git(root, "add", "-A");
  }

  async function copied(
    sources: readonly VendoredSource[] = [source],
  ): Promise<{
    repos: GitRepos;
    root: string;
    cloud: string;
    commit: string;
  }> {
    repos = await makeGitRepos();
    const cloud = await repos.clone("zotlit-cloud");
    await mkdir(join(cloud, "contract/src"), { recursive: true });
    await commitAt(cloud, "contract/LICENSE", { hours: 0, text: "MIT\n" });
    await commitAt(cloud, "contract/ir.ts", { hours: 0, text: "ir\n" });
    await commitAt(cloud, "contract/src/a.ts", { hours: 0, text: "a\n" });
    const commit = await commitAt(cloud, "contract/src/b.ts", {
      hours: 0,
      text: "b\n",
    });
    const root = await repos.clone("workspace");
    await copy({ root, cloud, commit }, sources);
    return { repos, root, cloud, commit };
  }

  async function cloneOf(
    repos: GitRepos,
    cloud: string,
    ...options: string[]
  ): Promise<string> {
    await git(cloud, "push", "-q", "origin", "HEAD:main");
    const clone = join(repos.root, "clone");
    await git(
      repos.root,
      "clone",
      "-q",
      ...options,
      `file://${repos.remote}`,
      clone,
    );
    return clone;
  }

  const check = (
    root: string,
    sources: Readonly<Record<string, VendoredSource>>,
    { env = {}, nowMs = hour(100), ci = false }: Partial<DriftRun> = {},
  ): Promise<string[]> => checkVendoredDrift(root, sources, { env, nowMs, ci });

  const failure = (outcome: Promise<string[]>): Promise<string> =>
    outcome.then(
      (notices) => `passed with ${JSON.stringify(notices)}`,
      (error: Error) => error.message,
    );

  const moreHistory =
    "In CI the step fails without the age. Clone owner/cloud with more history, for example git clone --shallow-since=96.hours.ago --single-branch --branch next https://github.com/owner/cloud.git <folder>, then git -C <folder> fetch --deepen=1";

  const report = (
    {
      checkout,
      head,
      recorded,
    }: {
      readonly checkout: string;
      readonly head: string;
      readonly recorded: string;
    },
    lines: readonly string[],
  ): string =>
    [
      `packages/cloud/vendor/provenance.json records owner/cloud at ${recorded.slice(0, 12)}. At ${head.slice(0, 12)}, ${checkout} differs:`,
      ...lines,
      "Copy the source again: node packages/scripts/scripts/vendor-upstream.ts cloud",
    ].join("\n");

  it("finds no drift when the later commits of the checkout change no copied file", async () => {
    const { root, cloud } = await copied();
    await commitAt(cloud, "contract/package.json", { hours: 1, text: "{}\n" });
    expect(await check(root, { cloud: source })).toEqual([]);
  });

  it("passes with a notice while the oldest change that the copy lacks is younger than the grace time", async () => {
    const { root, cloud, commit } = await copied();
    const head = await commitAt(cloud, "contract/src/a.ts", {
      hours: 1,
      text: "a2\n",
    });
    expect(await check(root, { cloud: source }, { nowMs: hour(50) })).toEqual([
      report({ checkout: cloud, head, recorded: commit }, [
        "  changed contract/src/a.ts",
        "The oldest change that the copy lacks is 49 hours old. The step fails when it is more than 72 hours old.",
      ]),
    ]);
  });

  it("names each changed, new and gone file and each port, and fails with the age past the grace time", async () => {
    const { root, cloud, commit } = await copied();
    await commitAt(cloud, "contract/src/a.ts", { hours: 1, text: "a2\n" });
    await commitAt(cloud, "contract/src/c.ts", { hours: 2, text: "c\n" });
    await commitAt(cloud, "contract/ir.ts", { hours: 3, text: "ir2\n" });
    const head = await commitAt(cloud, "contract/src/b.ts", { hours: 4 });
    expect(
      await failure(check(root, { cloud: source }, { nowMs: hour(80) })),
    ).toBe(
      report({ checkout: cloud, head, recorded: commit }, [
        "  changed contract/src/a.ts",
        "  gone    contract/src/b.ts",
        "  new     contract/src/c.ts",
        "  port    contract/ir.ts into src/ir.ts (Local types.)",
        "Change the file of each port line by hand first.",
        "The oldest change that the copy lacks is 79 hours old, more than the grace time of 72 hours.",
      ]),
    );
  });

  it("names each changed and gone file of renames by its source path, with the age of the source change", async () => {
    const renamed: VendoredSource = {
      ...source,
      paths: ["contract/LICENSE"],
      renames: {
        "contract/src/a.ts": "own/a.ts",
        "contract/src/b.ts": "own/b.ts",
      },
    };
    const { root, cloud, commit } = await copied([renamed]);
    expect(await check(root, { cloud: renamed })).toEqual([]);
    await commitAt(cloud, "contract/src/a.ts", { hours: 1, text: "a2\n" });
    const head = await commitAt(cloud, "contract/src/b.ts", { hours: 4 });
    expect(
      await failure(check(root, { cloud: renamed }, { nowMs: hour(80) })),
    ).toBe(
      report({ checkout: cloud, head, recorded: commit }, [
        "  changed contract/src/a.ts",
        "  gone    contract/src/b.ts",
        "The oldest change that the copy lacks is 79 hours old, more than the grace time of 72 hours.",
      ]),
    );
  });

  it("takes the age of the oldest change over the changed files and their commits", async () => {
    const { root, cloud } = await copied();
    await commitAt(cloud, "contract/src/b.ts", { hours: 1, text: "b2\n" });
    await commitAt(cloud, "contract/src/a.ts", { hours: 70, text: "a2\n" });
    await commitAt(cloud, "contract/src/b.ts", { hours: 71, text: "b3\n" });
    expect(
      await failure(check(root, { cloud: source }, { nowMs: hour(74) })),
    ).toContain(
      "The oldest change that the copy lacks is 73 hours old, more than the grace time of 72 hours.",
    );
  });

  it("finds the change by content when the copy records a commit of a squashed branch", async () => {
    const { repos, root, cloud } = await copied();
    await git(cloud, "switch", "-q", "-c", "feat");
    const branch = await commitAt(cloud, "contract/src/a.ts", {
      hours: 1,
      text: "a2\n",
    });
    await copy({ root, cloud, commit: branch });
    await git(cloud, "switch", "-q", "main");
    await commitAt(cloud, "contract/src/a.ts", { hours: 2, text: "a2\n" });
    await git(cloud, "branch", "-q", "-D", "feat");
    const head = await commitAt(cloud, "contract/src/a.ts", {
      hours: 12,
      text: "a3\n",
    });
    const clone = await cloneOf(repos, cloud, "--single-branch");
    const lines = [
      "  changed contract/src/a.ts",
      "The oldest change that the copy lacks is 8 hours old. The step fails when it is more than 72 hours old.",
    ];
    expect(await check(root, { cloud: source }, { nowMs: hour(20) })).toEqual([
      report({ checkout: cloud, head, recorded: branch }, lines),
    ]);
    expect(
      await check(
        root,
        { cloud: source },
        { env: { ZOTLIT_CLOUD_DIR: clone }, nowMs: hour(20), ci: true },
      ),
    ).toEqual([report({ checkout: clone, head, recorded: branch }, lines)]);
  });

  it("fails when a shallow history starts more than the grace time ago and the file differs there", async () => {
    const { repos, root, cloud, commit } = await copied();
    await commitAt(cloud, "contract/src/a.ts", { hours: 1, text: "a2\n" });
    const head = await commitAt(cloud, "contract/package.json", {
      hours: 2,
      text: "{}\n",
    });
    const shallow = await cloneOf(repos, cloud, "--depth", "1");
    expect(
      await failure(
        check(
          root,
          { cloud: source },
          { env: { ZOTLIT_CLOUD_DIR: shallow }, nowMs: hour(80) },
        ),
      ),
    ).toBe(
      report({ checkout: shallow, head, recorded: commit }, [
        "  changed contract/src/a.ts",
        "The oldest change that the copy lacks is at least 78 hours old, more than the grace time of 72 hours.",
      ]),
    );
  });

  it("passes with a notice in a local run and fails in CI when the history is too short for the age", async () => {
    const { repos, root, cloud, commit } = await copied();
    const head = await commitAt(cloud, "contract/src/c.ts", {
      hours: 1,
      text: "c\n",
    });
    const shallow = await cloneOf(repos, cloud, "--depth", "1");
    const run = { env: { ZOTLIT_CLOUD_DIR: shallow }, nowMs: hour(10) };
    const text = report({ checkout: shallow, head, recorded: commit }, [
      "  new     contract/src/c.ts",
      `The age of the oldest change that the copy lacks is not known: ${shallow} holds the history back to 2026-12-01T01:00:00Z only.`,
      moreHistory,
    ]);
    expect(await check(root, { cloud: source }, run)).toEqual([text]);
    expect(
      await failure(check(root, { cloud: source }, { ...run, ci: true })),
    ).toBe(text);
  });

  it("finds the age after git fetch --deepen=1 when the change is the oldest commit of a --shallow-since clone", async () => {
    const { repos, root, cloud, commit } = await copied();
    await commitAt(cloud, "contract/src/a.ts", { hours: 30, text: "a2\n" });
    const head = await commitAt(cloud, "contract/package.json", {
      hours: 60,
      text: "{}\n",
    });
    const since = Temporal.Instant.fromEpochMilliseconds(hour(29)).toString();
    const clone = await cloneOf(
      repos,
      cloud,
      `--shallow-since=${since}`,
      "--single-branch",
    );
    const run = { env: { ZOTLIT_CLOUD_DIR: clone }, nowMs: hour(80), ci: true };
    const expected = (...age: string[]) =>
      report({ checkout: clone, head, recorded: commit }, [
        "  changed contract/src/a.ts",
        ...age,
      ]);
    expect(await failure(check(root, { cloud: source }, run))).toBe(
      expected(
        `The age of the oldest change that the copy lacks is not known: ${clone} holds the history back to 2026-12-02T06:00:00Z only.`,
        moreHistory,
      ),
    );
    await git(clone, "fetch", "-q", "--deepen=1");
    expect(await check(root, { cloud: source }, run)).toEqual([
      expected(
        "The oldest change that the copy lacks is 50 hours old. The step fails when it is more than 72 hours old.",
      ),
    ]);
  });

  it("fails in CI when no commit of the branch has the recorded content", async () => {
    const { root, cloud } = await copied();
    await git(cloud, "switch", "-q", "-c", "feat");
    const branch = await commitAt(cloud, "contract/src/a.ts", {
      hours: 1,
      text: "a2\n",
    });
    await copy({ root, cloud, commit: branch });
    await git(cloud, "switch", "-q", "main");
    const head = await commitAt(cloud, "contract/package.json", {
      hours: 2,
      text: "{}\n",
    });
    expect(await failure(check(root, { cloud: source }, { ci: true }))).toBe(
      report({ checkout: cloud, head, recorded: branch }, [
        "  changed contract/src/a.ts",
        `The age of the oldest change that the copy lacks is not known: no commit on the first-parent history of HEAD in ${cloud} has the recorded content, so the copy comes from a commit that is not on this branch.`,
        "In CI the step fails without the age.",
      ]),
    );
  });

  it("passes with a notice when the checkout is behind the copy", async () => {
    const { repos, root, cloud, commit } = await copied();
    await git(cloud, "reset", "-q", "--hard", "HEAD~1");
    const parent = await git(cloud, "rev-parse", "HEAD");
    const full = await repos.clone("full");
    const seed = await git(full, "rev-parse", "HEAD");
    const behind = (checkout: string, head: string) =>
      `cloud: ${checkout} at ${head.slice(0, 12)} is behind the copy, which records ${commit.slice(0, 12)}; drift not checked. Update the checkout, for example git -C ${checkout} pull.`;
    expect(await check(root, { cloud: source })).toEqual([
      behind(cloud, parent),
    ]);
    expect(
      await check(root, { cloud: source }, { env: { ZOTLIT_CLOUD_DIR: full } }),
    ).toEqual([behind(full, seed)]);
  });

  it("reads only the provenance.json in the folder of each source", async () => {
    const license: VendoredSource = {
      ...source,
      dest: "packages/cloud/license",
      paths: ["contract/LICENSE"],
      follows: undefined,
    };
    const { root, cloud } = await copied([source, license]);
    await commitAt(cloud, "contract/src/a.ts", { hours: 1, text: "a2\n" });
    const message = await failure(check(root, { cloud: source, license }));
    expect(message).toContain("packages/cloud/vendor/provenance.json records");
    expect(message).toContain("vendor-upstream.ts cloud");
    expect(message).not.toContain("packages/cloud/license");
    expect(message).not.toContain("vendor-upstream.ts license");
  });

  it("skips the drift step with the reason that the source gives", async () => {
    const { root, cloud } = await copied();
    await commitAt(cloud, "contract/src/a.ts", { hours: 1, text: "a2\n" });
    const stable = {
      ...source,
      skipDrift: "stable: the copies come from the promotion of next",
    };
    expect(await check(root, { cloud: stable })).toEqual([
      "cloud: stable: the copies come from the promotion of next; drift not checked.",
    ]);
  });

  it("fails on a provenance.json in the folder of the source that is not a copy record", async () => {
    const { root } = await copied();
    await writeFile(join(root, source.dest, "provenance.json"), "{}\n");
    expect(await failure(check(root, { cloud: source }))).toBe(
      "packages/cloud/vendor/provenance.json has no commit or no list of paths, so it is not a copy record of cloud. Write it again with node packages/scripts/scripts/vendor-upstream.ts cloud.",
    );
  });

  it("passes with a notice when no checkout is beside the repository", async () => {
    const { root, cloud } = await copied();
    await rm(cloud, { recursive: true, force: true });
    expect(await check(root, { cloud: source }, { ci: true })).toEqual([
      `cloud: no checkout at ${cloud}; drift not checked.`,
    ]);
  });

  it("fails when the checkout variable names a folder that does not exist", async () => {
    const { repos, root } = await copied();
    const missing = join(repos.root, "missing");
    expect(
      await failure(
        check(root, { cloud: source }, { env: { ZOTLIT_CLOUD_DIR: missing } }),
      ),
    ).toBe(`cloud: ZOTLIT_CLOUD_DIR names ${missing}, which does not exist.`);
  });

  it("reads the checkout of the same branch first, with / as -", async () => {
    repos = await makeGitRepos();
    const root = await repos.clone("workspace");
    await git(root, "switch", "-q", "-c", "feat/x");
    const pair = join(repos.root, "zotlit-cloud.feat-x");
    await mkdir(pair);
    expect(await checkoutDir(root, "zotlit-cloud", {})).toBe(pair);
  });
});
