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
    await writeFile(join(cwd, "contract/src/api.ts"), "edited\n");
    await expect(
      resolveCheckoutCommit({ checkout: cwd, ref: "HEAD", paths }),
    ).rejects.toThrow(/uncommitted changes[^]*contract\/src\/api\.ts/);
    await git(cwd, "checkout", "--", "contract/src/api.ts");
    await writeFile(join(cwd, "contract/src/new.ts"), "untracked\n");
    await expect(
      resolveCheckoutCommit({ checkout: cwd, ref: "HEAD", paths }),
    ).rejects.toThrow(/uncommitted changes[^]*contract\/src\/new\.ts/);
  });

  it("resolves the ref to its commit, with a change outside the vendored paths", async () => {
    const { cwd, commit } = await checkout();
    await writeFile(join(cwd, "contract/package.json"), '{"edited":true}\n');
    expect(
      await resolveCheckoutCommit({ checkout: cwd, ref: "HEAD", paths }),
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
      source: {
        repository: "owner/lib",
        dest: "unused",
        paths: ["lib", "LICENSE"],
        next: "",
      },
      tree,
      dest,
      commit: "c".repeat(40),
    });
    await git(cwd, "add", "-A");
    return { cwd, dest };
  }

  it("passes when each vendored file is as the provenance commit has it", async () => {
    const { cwd } = await workspace();
    await expect(checkVendoredTrees(cwd)).resolves.toBeUndefined();
  });

  it("names each changed, added and missing file of a vendored tree", async () => {
    const { cwd, dest } = await workspace();
    await writeFile(join(dest, "lib/a.js"), "patched\n");
    await writeFile(join(dest, "lib/deep/c.js"), "c\n");
    await rm(join(dest, "LICENSE"));
    const failure = checkVendoredTrees(cwd);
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
    await expect(checkVendoredTrees(cwd)).rejects.toThrow(
      /packages\/x\/vendor\/provenance.json records no sha256/,
    );
  });

  it("names the vendored tree whose provenance.json is deleted", async () => {
    const { cwd, dest } = await workspace();
    await rm(join(dest, "provenance.json"));
    await expect(checkVendoredTrees(cwd)).rejects.toThrow(
      /packages\/x\/vendor\/provenance.json is missing, so the vendored tree packages\/x\/vendor has no check/,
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
    await expect(checkVendoredTrees(cwd)).resolves.toBeUndefined();
  });
});
