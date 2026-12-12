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
import { afterEach, describe, expect, it } from "vitest";

import type { GitRepos } from "./__fixtures__/git-repos.ts";
import { git, makeGitRepos } from "./__fixtures__/git-repos.ts";
import type { VendoredSource } from "./vendor-upstream.ts";
import {
  checkoutDir,
  checkVendoredDrift,
  checkVendoredTrees,
  daySuffixes,
  extractCheckoutPaths,
  installVendoredTree,
  readPropertiesValue,
  resolveCheckoutCommit,
} from "./vendor-upstream.ts";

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

  async function workspace(): Promise<{ cwd: string; dest: string }> {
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
      source: sources.lib,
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
    await repos.commit(cloud, "contract/LICENSE", { text: "MIT\n" });
    await repos.commit(cloud, "contract/ir.ts", { text: "ir\n" });
    await repos.commit(cloud, "contract/src/a.ts", { text: "a\n" });
    const commit = await repos.commit(cloud, "contract/src/b.ts", {
      text: "b\n",
    });
    const root = await repos.clone("workspace");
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
    return { repos, root, cloud, commit };
  }

  async function shallowClone(repos: GitRepos, cloud: string): Promise<string> {
    await git(cloud, "push", "-q", "origin", "HEAD:main");
    const shallow = join(repos.root, "shallow");
    await git(
      repos.root,
      "clone",
      "-q",
      "--depth",
      "1",
      `file://${repos.remote}`,
      shallow,
    );
    return shallow;
  }

  const failure = (check: Promise<string[]>): Promise<string> =>
    check.then(
      (notices) => `passed with ${JSON.stringify(notices)}`,
      (error: Error) => error.message,
    );

  it("finds no drift when the later commits of the checkout change no copied file", async () => {
    const { repos, root, cloud } = await copied();
    await repos.commit(cloud, "contract/package.json", { text: "{}\n" });
    expect(await checkVendoredDrift(root, { cloud: source }, {})).toEqual([]);
  });

  it("names each changed, new and gone file, and each port whose source changed", async () => {
    const { repos, root, cloud, commit } = await copied();
    await repos.commit(cloud, "contract/src/a.ts", { text: "a2\n" });
    await repos.commit(cloud, "contract/src/c.ts", { text: "c\n" });
    await repos.commit(cloud, "contract/ir.ts", { text: "ir2\n" });
    await git(cloud, "rm", "-q", "contract/src/b.ts");
    await git(cloud, "commit", "-q", "-m", "remove b");
    const head = await git(cloud, "rev-parse", "HEAD");
    expect(await failure(checkVendoredDrift(root, { cloud: source }, {}))).toBe(
      `packages/cloud/vendor/provenance.json records owner/cloud at ${commit.slice(0, 12)}. At ${head.slice(0, 12)}, ${cloud} differs:
  changed contract/src/a.ts
  gone    contract/src/b.ts
  new     contract/src/c.ts
  port    contract/ir.ts into src/ir.ts (Local types.)
Change the file of each port line by hand first.
Copy the source again: node packages/scripts/scripts/vendor-upstream.ts cloud
A change to a copied file of owner/cloud is a pair of pull requests: the change in owner/cloud, and the new copy in this repository.`,
    );
  });

  it("compares a shallow clone that does not hold the recorded commit", async () => {
    const { repos, root, cloud } = await copied();
    await repos.commit(cloud, "contract/src/a.ts", { text: "a2\n" });
    const shallow = await shallowClone(repos, cloud);
    expect(
      await failure(
        checkVendoredDrift(
          root,
          { cloud: source },
          { ZOTLIT_CLOUD_DIR: shallow },
        ),
      ),
    ).toMatch(/differs:\n {2}changed contract\/src\/a\.ts\n/);
  });

  it("passes with a notice when the checkout is behind the copy", async () => {
    const { repos, root, cloud, commit } = await copied();
    await git(cloud, "reset", "-q", "--hard", "HEAD~1");
    const parent = await git(cloud, "rev-parse", "HEAD");
    const full = await repos.clone("full");
    const seed = await git(full, "rev-parse", "HEAD");
    const behind = (checkout: string, head: string) =>
      `cloud: ${checkout} at ${head.slice(0, 12)} is behind the copy, which records ${commit.slice(0, 12)}; drift not checked. Update the checkout, for example git -C ${checkout} pull.`;
    expect(await checkVendoredDrift(root, { cloud: source }, {})).toEqual([
      behind(cloud, parent),
    ]);
    expect(
      await checkVendoredDrift(
        root,
        { cloud: source },
        { ZOTLIT_CLOUD_DIR: full },
      ),
    ).toEqual([behind(full, seed)]);
  });

  it("reads only the provenance.json in the folder of each source", async () => {
    const license: VendoredSource = {
      ...source,
      dest: "packages/cloud/license",
      paths: ["contract/LICENSE"],
      follows: undefined,
    };
    const { repos, root, cloud } = await copied([source, license]);
    await repos.commit(cloud, "contract/src/a.ts", { text: "a2\n" });
    const message = await failure(
      checkVendoredDrift(root, { cloud: source, license }, {}),
    );
    expect(message).toContain("packages/cloud/vendor/provenance.json records");
    expect(message).toContain("vendor-upstream.ts cloud\n");
    expect(message).not.toContain("packages/cloud/license");
    expect(message).not.toContain("vendor-upstream.ts license");
  });

  it("skips the drift step with the reason that the source gives", async () => {
    const { repos, root, cloud } = await copied();
    await repos.commit(cloud, "contract/src/a.ts", { text: "a2\n" });
    const stable = {
      ...source,
      skipDrift: "stable: the copies come from the promotion of next",
    };
    expect(await checkVendoredDrift(root, { cloud: stable }, {})).toEqual([
      "cloud: stable: the copies come from the promotion of next; drift not checked.",
    ]);
  });

  it("fails on a provenance.json in the folder of the source that is not a copy record", async () => {
    const { root } = await copied();
    await writeFile(join(root, source.dest, "provenance.json"), "{}\n");
    expect(await failure(checkVendoredDrift(root, { cloud: source }, {}))).toBe(
      "packages/cloud/vendor/provenance.json has no commit or no list of paths, so it is not a copy record of cloud. Write it again with node packages/scripts/scripts/vendor-upstream.ts cloud.",
    );
  });

  it("passes with a notice when no checkout is beside the repository", async () => {
    const { root, cloud } = await copied();
    await rm(cloud, { recursive: true, force: true });
    expect(await checkVendoredDrift(root, { cloud: source }, {})).toEqual([
      `cloud: no checkout at ${cloud}; drift not checked.`,
    ]);
  });

  it("fails when the checkout variable names a folder that does not exist", async () => {
    const { repos, root } = await copied();
    const missing = join(repos.root, "missing");
    expect(
      await failure(
        checkVendoredDrift(
          root,
          { cloud: source },
          { ZOTLIT_CLOUD_DIR: missing },
        ),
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
