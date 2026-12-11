import type { GitRepos } from "#git-repos";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { siteChangelog } from "./site-changelog.ts";

import { git, makeGitRepos } from "#git-repos";

describe("siteChangelog", () => {
  let repos: GitRepos;
  let site: string;

  beforeEach(async () => {
    repos = await makeGitRepos();
    site = await repos.clone("site");
    await git(site, "switch", "-q", "-c", "next", "origin/main");
    await mkdir(join(site, "content/changelog"), { recursive: true });
    await mkdir(join(site, "messages"), { recursive: true });
    await repos.commit(site, "content/changelog/2.3.0.mdx", {
      text: "Open <SettingsPath page={m.docs_settings()} /> and <UiLabel name={m.plugin_label()} />.\n",
    });
    await repos.commit(site, "messages/en.json", {
      text: '{ "docs_settings": "Settings" }\n',
    });
    await git(site, "push", "-q", "origin", "next");
  });

  afterEach(async () => {
    await repos.dispose();
  });

  const read = (version = "2.3.0") =>
    siteChangelog({
      siteDir: site,
      branch: "next",
      version,
      productMessages: { plugin_label: "Insert citation" },
    });

  it("reads the page and the messages of the fetched branch, not of the working tree", async () => {
    await git(site, "switch", "-q", "-c", "elsewhere", "origin/main");

    const entry = await read();

    expect(entry.kind).toBe("entry");
    expect(entry.kind === "entry" && entry.text).toContain("Settings");
    expect(entry.kind === "entry" && entry.text).toContain("Insert citation");
  });

  it("reports a missing page", async () => {
    expect(await read("2.4.0")).toEqual({ kind: "missing", version: "2.4.0" });
  });

  it("fails with a next step when the site has no messages/en.json", async () => {
    await rm(join(site, "messages/en.json"));
    await git(site, "commit", "-q", "-am", "remove messages");
    await git(site, "push", "-q", "origin", "next");

    await expect(read()).rejects.toThrow(
      /next of zotlit-site at [0-9a-f]{12} .* has no messages\/en\.json.*run pnpm release again/,
    );
  });
});
