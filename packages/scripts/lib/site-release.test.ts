import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

import type { GitRepos } from "./__fixtures__/git-repos.ts";
import { git, makeGitRepos } from "./__fixtures__/git-repos.ts";
import type { Git } from "./site-release.ts";
import {
  codeRelease,
  convertImports,
  deployVerdict,
  gitIn,
  liveVersion,
  nextSiteTag,
  parseVersionDocument,
  pickedFrom,
  pickOnto,
  planPicks,
  prPicks,
  publishRelease,
  revertContent,
  revertTo,
  syncTo,
  tagMessage,
} from "./site-release.ts";

const SLOW = 20_000;

describe("convertImports", () => {
  const has = (name: string) => ["callout", "learn/lesson-mdx"].includes(name);

  it("moves the old @/ imports to the #-subpaths and leaves # imports as they are", () => {
    const text = [
      'import { Callout } from "@/components/callout";',
      "import { Step } from '@/components/learn/lesson-mdx';",
      'import { m } from "@/paraglide/messages.js";',
      'import { Tabs } from "#components/callout.tsx";',
      "",
      "Text that names @/components/callout stays.",
    ].join("\n");

    expect(convertImports(text, has)).toEqual({
      text: [
        'import { Callout } from "#components/callout.tsx";',
        "import { Step } from '#components/learn/lesson-mdx.tsx';",
        'import { m } from "#paraglide/messages.js";',
        'import { Tabs } from "#components/callout.tsx";',
        "",
        "Text that names @/components/callout stays.",
      ].join("\n"),
      missing: [],
      unknown: [],
    });
  });

  it("names a component the code lacks in either import style", () => {
    expect(
      convertImports(
        'import { X } from "#components/gone.tsx";\nimport { C } from "#components/callout.tsx";',
        has,
      ),
    ).toMatchObject({ missing: ["gone"], unknown: [] });
  });

  it("names a component the code lacks and an import it cannot map", () => {
    expect(
      convertImports(
        'import { X } from "@/components/gone";\nimport { y } from "@/lib/y";',
        has,
      ),
    ).toMatchObject({ missing: ["gone"], unknown: ["@/lib/y"] });
  });
});

describe("site tags", () => {
  it("numbers the next release after the greatest site tag", () => {
    expect(nextSiteTag(["site-2", "site-10", "site-x", "2.3.0"])).toBe(
      "site-11",
    );
    expect(nextSiteTag([])).toBe("site-1");
  });

  it("reads the live tag from the version document", () => {
    expect(parseVersionDocument({ tag: "site-4" })).toBe("site-4");
    expect(parseVersionDocument({ tag: null })).toBeUndefined();
    expect(parseVersionDocument("oops")).toBeUndefined();
  });
});

describe("pickedFrom", () => {
  it("takes the last cherry-pick line, which the site release wrote", () => {
    const first = "a".repeat(40);
    const last = "b".repeat(40);
    expect(
      pickedFrom(
        `fix\n\n(cherry picked from commit ${first})\n\n(cherry picked from commit ${last})`,
      ),
    ).toBe(last);
    expect(pickedFrom("fix")).toBeUndefined();
  });
});

describe("prPicks", () => {
  const fix = `04f807253${"a".repeat(31)}`;
  const other = `04f8${"b".repeat(36)}`;
  const commits = [`${"c".repeat(40)}`, fix, other];

  it("takes every commit of a record PR, or the one commit a prefix names", () => {
    expect(prPicks({ pr: 478 }, commits)).toEqual(commits);
    expect(prPicks({ pr: 478, commit: "04f807253" }, commits)).toEqual([fix]);
  });

  it("refuses a prefix that names no commit of the PR, or several", () => {
    expect(() => prPicks({ pr: 478, commit: "deadbeef" }, commits)).toThrow(
      "deadbeef is not a commit of record PR #478",
    );
    expect(() => prPicks({ pr: 478, commit: "04f8" }, commits)).toThrow(
      "04f8 names several commits of record PR #478",
    );
  });

  it("names the code commit and the content of a code release in the tag message", () => {
    const message = tagMessage({
      tag: "site-17",
      mode: "code",
      live: "site-16",
      main: "m",
      picks: [],
      code: "c".repeat(40),
    });
    expect(message).toContain("Mode: code");
    expect(message).toContain(`Code: ${"c".repeat(40)}`);
    expect(message).toContain("Content: site-16");
    expect(
      tagMessage({
        tag: "site-17",
        mode: "code",
        live: "site-16",
        main: "m",
        picks: [],
        code: "c".repeat(40),
        carried: ["a_key", "b_key"],
      }),
    ).toContain("Carried messages: a_key, b_key");
  });

  it("names the record PR of a pick in the tag message", () => {
    expect(
      tagMessage({
        tag: "site-5",
        mode: "pick",
        live: "site-4",
        main: "m",
        picks: [{ sha: fix, subject: "fix(docs): title", pr: 478 }],
      }),
    ).toContain(`Pick: ${fix} fix(docs): title (#478)`);
  });
});

describe("release commits", () => {
  let repos: GitRepos;
  let cwd: string;
  let g: Git;
  let seed: string;
  const files = async (commit: string) =>
    (await git(cwd, "ls-tree", "--name-only", commit)).split("\n");
  const show = async (commit: string, file: string) =>
    await git(cwd, "show", `${commit}:${file}`);

  beforeEach(async () => {
    repos = await makeGitRepos();
    cwd = await repos.clone("work");
    g = gitIn(cwd);
    seed = await git(cwd, "rev-parse", "HEAD");
  });
  afterEach(async () => {
    await repos.dispose();
  });

  it(
    "picks a later fix onto the live site and leaves the earlier unfinished change out",
    async () => {
      await repos.commit(cwd, "feature.txt", { text: "unfinished\n" });
      const fix = await repos.commit(cwd, "fix.txt", { text: "fix\n" });

      const result = await pickOnto(g, seed, [fix]);

      expect(await files(result.commit)).toEqual(["README.md", "fix.txt"]);
      expect(
        await git(cwd, "log", "-1", "--format=%B", result.commit),
      ).toContain(`(cherry picked from commit ${fix})`);
      expect(await git(cwd, "rev-parse", `${result.commit}^`)).toBe(seed);

      const again = await pickOnto(g, result.commit, [fix]);
      expect(again.commit).toBe(result.commit);
      expect(again.contained.map((pick) => pick.sha)).toEqual([fix]);
    },
    SLOW,
  );

  it(
    "orders picks as main does, notes live ones, and refuses a commit main lacks",
    async () => {
      const a = await repos.commit(cwd, "a.txt", { text: "a\n" });
      const b = await repos.commit(cwd, "b.txt", { text: "b\n" });
      const c = await repos.commit(cwd, "c.txt", { text: "c\n" });

      expect(await planPicks(g, { live: a, main: c, shas: [c, a, b] })).toEqual(
        { pending: [b, c], live: [a] },
      );

      await git(cwd, "switch", "-q", "-c", "side", seed);
      const side = await repos.commit(cwd, "d.txt", { text: "d\n" });
      await expect(
        planPicks(g, { live: seed, main: c, shas: [side] }),
      ).rejects.toThrow(/is not on main/);
    },
    SLOW,
  );

  it(
    "refuses a fix that depends on a change the live site lacks",
    async () => {
      await repos.commit(cwd, "page.txt", { text: "draft\n" });
      const fix = await repos.commit(cwd, "page.txt", {
        text: "draft fixed\n",
      });

      await expect(pickOnto(g, seed, [fix])).rejects.toThrow(
        /conflicts with the live site in: page\.txt/,
      );
    },
    SLOW,
  );

  it(
    "syncs to main on top of the live picks once main holds them",
    async () => {
      await repos.commit(cwd, "feature.txt", { text: "unfinished\n" });
      const fix = await repos.commit(cwd, "fix.txt", { text: "fix\n" });
      const live = (await pickOnto(g, seed, [fix])).commit;
      const later = await repos.commit(cwd, "feature.txt", { text: "done\n" });

      const result = await syncTo(g, {
        live: live,
        target: later,
        main: later,
      });

      expect(result.lost).toEqual([]);
      expect(
        (await git(cwd, "log", "-1", "--format=%P", result.commit)).split(" "),
      ).toEqual([live, later]);
      expect(await show(result.commit, "feature.txt")).toBe("done");
    },
    SLOW,
  );

  it(
    "refuses a sync to a commit that lacks a live pick or a live main commit",
    async () => {
      const draft = await repos.commit(cwd, "feature.txt", { text: "a\n" });
      const fix = await repos.commit(cwd, "fix.txt", { text: "fix\n" });
      const live = (await pickOnto(g, seed, [fix])).commit;

      const result = await syncTo(g, { live, target: draft, main: fix });
      expect(result.lost.map((pick) => pick.sha)).toEqual([fix]);

      const synced = await syncTo(g, { live, target: fix, main: fix });
      const back = await syncTo(g, {
        live: synced.commit,
        target: draft,
        main: fix,
      });
      expect(back.lost.map((pick) => pick.sha)).toContain(fix);
    },
    SLOW,
  );

  it(
    "fast-forwards when the live site is a commit of main",
    async () => {
      const next = await repos.commit(cwd, "page.txt", { text: "new\n" });
      expect(
        (await syncTo(g, { live: seed, target: next, main: next })).commit,
      ).toBe(next);
    },
    SLOW,
  );

  it(
    "reverts to an earlier release on top of the live one",
    async () => {
      await git(cwd, "tag", "-a", "site-1", seed, "-m", "site-1");
      const next = await repos.commit(cwd, "page.txt", { text: "bad\n" });

      const commit = await revertTo(g, next, "refs/tags/site-1");

      expect(await git(cwd, "rev-parse", `${commit}^`)).toBe(next);
      expect(await files(commit)).toEqual(["README.md"]);
      expect(await git(cwd, "log", "-1", "--format=%B", commit)).toContain(
        "Site-Revert: refs/tags/site-1",
      );
    },
    SLOW,
  );

  describe("content revert", () => {
    const page = "apps/docs/content/page.mdx";
    beforeEach(async () => {
      await mkdir(join(cwd, "apps/docs/content"), { recursive: true });
      await mkdir(join(cwd, "messages"), { recursive: true });
    });

    it(
      "serves the docs content of a prepared commit on top of the live release",
      async () => {
        const live = await repos.commit(cwd, page, { text: "beta\n" });
        await repos.commit(cwd, page, { text: "stable\n" });
        const prepared = await repos.commit(cwd, "messages/en.json", {
          text: "{}\n",
          message: "Serve the stable content again",
        });

        const commit = await revertContent(g, live, prepared);

        expect(await git(cwd, "log", "-1", "--format=%P", commit)).toBe(live);
        expect(await git(cwd, "rev-parse", `${commit}^{tree}`)).toBe(
          await git(cwd, "rev-parse", `${prepared}^{tree}`),
        );
        const body = await git(cwd, "log", "-1", "--format=%B", commit);
        expect(body).toContain("Serve the stable content again");
        expect(body).toContain(`Site-Revert: ${prepared}`);
      },
      SLOW,
    );

    it(
      "refuses a prepared commit that changes files outside the docs content and the messages",
      async () => {
        const live = await repos.commit(cwd, page, { text: "beta\n" });
        await repos.commit(cwd, page, { text: "stable\n" });
        const prepared = await repos.commit(cwd, "server.ts", {
          text: "old\n",
        });

        await expect(revertContent(g, live, prepared)).rejects.toThrow(
          /also changes server\.ts/,
        );
      },
      SLOW,
    );

    it(
      "serves the docs images of a prepared commit, but not the landing images that the site code owns",
      async () => {
        const live = await repos.commit(cwd, page, { text: "beta\n" });
        await mkdir(join(cwd, "apps/docs/public/img/how-to"), {
          recursive: true,
        });
        await mkdir(join(cwd, "apps/docs/public/img/landing"), {
          recursive: true,
        });
        const prepared = await repos.commit(
          cwd,
          "apps/docs/public/img/how-to/shot.webp",
          {
            text: "image\n",
          },
        );
        const commit = await revertContent(g, live, prepared);
        expect(await git(cwd, "rev-parse", `${commit}^{tree}`)).toBe(
          await git(cwd, "rev-parse", `${prepared}^{tree}`),
        );

        const landing = await repos.commit(
          cwd,
          "apps/docs/public/img/landing/hero.webp",
          {
            text: "image\n",
          },
        );
        await expect(revertContent(g, live, landing)).rejects.toThrow(
          /also changes apps\/docs\/public\/img\/landing\/hero\.webp/,
        );
      },
      SLOW,
    );

    it(
      "refuses a prepared commit that moves a file into the docs content",
      async () => {
        const live = await repos.commit(cwd, "server.ts", {
          text: "export const server = 1;\n",
        });
        await git(cwd, "mv", "server.ts", "apps/docs/content/server.ts");
        await git(cwd, "commit", "-q", "-m", "move");
        const prepared = await git(cwd, "rev-parse", "HEAD");

        await expect(revertContent(g, live, prepared)).rejects.toThrow(
          /also changes server\.ts/,
        );
      },
      SLOW,
    );

    it(
      "lets a later sync to main replace the content revert",
      async () => {
        const live = await repos.commit(cwd, page, { text: "beta\n" });
        await git(cwd, "switch", "-q", "-c", "prepared", live);
        const prepared = await repos.commit(cwd, page, { text: "stable\n" });
        const reverted = await revertContent(g, live, prepared);
        await git(cwd, "switch", "-q", "main");
        const stable = await repos.commit(cwd, page, { text: "released\n" });

        const result = await syncTo(g, {
          live: reverted,
          target: stable,
          main: stable,
        });

        expect(result.lost).toEqual([]);
        expect(result.reverts.map((pick) => pick.sha)).toEqual([reverted]);
      },
      SLOW,
    );
  });

  describe("code release", () => {
    const page = "apps/docs/content/page.mdx";
    const oldPage = [
      'import { Callout } from "@/components/callout";',
      'import { m } from "@/paraglide/messages.js";',
      "",
      "<Callout>{m.stable_key()}</Callout> The 2.2 page.",
      "",
    ].join("\n");
    const write = async (changes: Record<string, string | null>) => {
      for (const [path, text] of Object.entries(changes)) {
        if (text === null) {
          await rm(join(cwd, path));
          continue;
        }
        await mkdir(dirname(join(cwd, path)), { recursive: true });
        await writeFile(join(cwd, path), text);
      }
      await git(cwd, "add", "-A");
      await git(cwd, "commit", "-q", "-m", Object.keys(changes).join(", "));
      return await git(cwd, "rev-parse", "HEAD");
    };
    const messages = (keys: string[]) =>
      JSON.stringify(Object.fromEntries(keys.map((key) => [key, key])));

    let live: string;
    let base: string;
    beforeEach(async () => {
      base = await write({
        "project.inlang/settings.json": '{ "baseLocale": "en" }\n',
        "messages/en.json": messages(["stable_key"]),
        "apps/docs/src/components/callout.tsx": "export const Callout = 1;\n",
        "apps/docs/src/server.ts": "old\n",
        "apps/docs/public/img/learn/step.webp": "2.2 picture\n",
        "apps/docs/public/img/landing/hero.webp": "old hero\n",
        "skills/zotlit-query/SKILL.md": "contract 3\n",
        [page]: oldPage,
        "apps/docs/content/same.mdx": "same\n",
      });
      await git(cwd, "switch", "-q", "-c", "site");
      live = await write({ "apps/docs/content/fix.mdx": "a live fix\n" });
      await git(cwd, "switch", "-q", "main");
    });

    const mainCode = async (changes: Record<string, string | null> = {}) =>
      await write({
        "apps/docs/src/server.ts": "new\n",
        "messages/en.json": messages(["stable_key", "new_key"]),
        "apps/docs/public/img/learn/step.webp": "2.3 picture\n",
        "apps/docs/public/img/landing/hero.webp": "new hero\n",
        "skills/zotlit-query/SKILL.md": "contract 4\n",
        [page]: oldPage
          .replace('"@/components/callout"', '"#components/callout.tsx"')
          .replace('"@/paraglide/messages.js"', '"#paraglide/messages.js"')
          .replace("The 2.2 page.", "The 2.3 page."),
        "apps/docs/content/beta.mdx": "an unreleased page\n",
        ...changes,
      });

    it(
      "serves the code of main with the live docs content, on top of the live release",
      async () => {
        const code = await mainCode();

        const result = await codeRelease(g, {
          live,
          liveTag: "site-16",
          code,
        });

        expect(await git(cwd, "log", "-1", "--format=%P", result.commit)).toBe(
          live,
        );
        expect(result.converted).toEqual([page]);
        expect(await show(result.commit, "apps/docs/src/server.ts")).toBe(
          "new",
        );
        expect(await show(result.commit, "messages/en.json")).toContain(
          "new_key",
        );
        expect(
          await show(result.commit, "apps/docs/public/img/landing/hero.webp"),
        ).toBe("new hero");
        expect(
          await show(result.commit, "apps/docs/public/img/learn/step.webp"),
        ).toBe("2.2 picture");
        expect(await show(result.commit, "skills/zotlit-query/SKILL.md")).toBe(
          "contract 3",
        );
        expect(
          await git(
            cwd,
            "ls-tree",
            "-r",
            "--name-only",
            result.commit,
            "--",
            "apps/docs/content",
          ),
        ).toBe(
          [
            "apps/docs/content/fix.mdx",
            page,
            "apps/docs/content/same.mdx",
          ].join("\n"),
        );
        const diff = await git(
          cwd,
          "diff",
          "-U0",
          live,
          result.commit,
          "--",
          "apps/docs/content",
        );
        expect(
          diff.split("\n").filter((line) => /^[+-][^+-]/.test(line)),
        ).toEqual([
          '-import { Callout } from "@/components/callout";',
          '-import { m } from "@/paraglide/messages.js";',
          '+import { Callout } from "#components/callout.tsx";',
          '+import { m } from "#paraglide/messages.js";',
        ]);
        const body = await git(cwd, "log", "-1", "--format=%B", result.commit);
        expect(body).toContain(`Site-Code: ${code}`);
        expect(body).toContain("Site-Content: site-16");
      },
      SLOW,
    );

    it(
      "refuses code that lacks a component the live content imports",
      async () => {
        const code = await mainCode({
          "apps/docs/src/components/callout.tsx": null,
          [page]: "no imports\n",
        });

        await expect(
          codeRelease(g, { live, liveTag: "site-16", code }),
        ).rejects.toThrow(
          `${page} imports the component callout, which apps/docs/src/components of ${code.slice(0, 12)} lacks.`,
        );
      },
      SLOW,
    );

    it(
      "refuses code that lacks a component that converted live content imports",
      async () => {
        await git(cwd, "switch", "-q", "site");
        const converted = await write({
          [page]: 'import { Callout } from "#components/callout.tsx";\n',
        });
        await git(cwd, "switch", "-q", "main");
        const code = await mainCode({
          "apps/docs/src/components/callout.tsx": null,
          [page]: "no imports\n",
        });

        await expect(
          codeRelease(g, { live: converted, liveTag: "site-17", code }),
        ).rejects.toThrow(`${page} imports the component callout`);
      },
      SLOW,
    );

    it(
      "carries the live text of a key that the code dropped, after its own keys",
      async () => {
        await git(cwd, "switch", "-q", "site");
        const carrying = await write({
          "messages/en.json":
            '{\n  "stable_key": "Stable",\n  "shared": "live"\n}\n',
          "messages/zh-CN.json":
            '{\n  "stable_key": "稳定",\n  "shared": "live"\n}\n',
          "apps/docs/content/shared.mdx": "{m.shared()}\n",
        });
        await git(cwd, "switch", "-q", "main");
        const mainEn = '{\n  "new_key": "New",\n  "shared": "main"\n}\n';
        const code = await mainCode({
          "messages/en.json": mainEn,
          "messages/zh-CN.json": '{\n  "new_key": "新"\n}\n',
        });

        const result = await codeRelease(g, {
          live: carrying,
          liveTag: "site-17",
          code,
        });

        expect(result.carried).toEqual(["stable_key"]);
        expect(
          await git(cwd, "show", `${result.commit}:messages/en.json`),
        ).toBe(
          '{\n  "new_key": "New",\n  "shared": "main",\n  "stable_key": "Stable"\n}',
        );
        expect(
          await git(cwd, "show", `${result.commit}:messages/zh-CN.json`),
        ).toBe('{\n  "new_key": "新",\n  "stable_key": "稳定"\n}');
        expect(
          await git(cwd, "log", "-1", "--format=%B", result.commit),
        ).toContain("values of keys that main dropped: stable_key.");
      },
      SLOW,
    );

    it(
      "refuses a key that the live content uses and neither release holds",
      async () => {
        await git(cwd, "switch", "-q", "site");
        const broken = await write({
          "apps/docs/content/gone.mdx": "{m.gone_key()}\n",
        });
        await git(cwd, "switch", "-q", "main");
        const code = await mainCode();

        await expect(
          codeRelease(g, { live: broken, liveTag: "site-17", code }),
        ).rejects.toThrow(
          "nor those of site-17 hold keys that the content of site-17 uses: gone_key (apps/docs/content/gone.mdx)",
        );
      },
      SLOW,
    );

    it(
      "lets a later docs commit of main pick cleanly, and a later sync replace the release",
      async () => {
        const code = await mainCode();
        const release = await codeRelease(g, {
          live,
          liveTag: "site-16",
          code,
        });
        const docs = await write({
          "apps/docs/content/new.mdx":
            'import { Callout } from "#components/callout.tsx";\n\n<Callout />\n',
          "apps/docs/content/same.mdx": "same, clearer\n",
        });

        const picked = await pickOnto(g, release.commit, [docs]);

        expect(picked.picked.map((pick) => pick.sha)).toEqual([docs]);
        expect(await show(picked.commit, "apps/docs/content/same.mdx")).toBe(
          "same, clearer",
        );
        expect(await show(picked.commit, page)).toContain("The 2.2 page.");

        const sync = await syncTo(g, {
          live: picked.commit,
          target: docs,
          main: docs,
        });
        expect(sync.lost).toEqual([]);
        expect(sync.reverts.map((pick) => pick.sha)).toEqual([release.commit]);

        const back = await syncTo(g, {
          live: picked.commit,
          target: base,
          main: docs,
        });
        expect(back.lost.map((pick) => pick.sha)).toContain(code);
      },
      SLOW,
    );

    it(
      "pushes the tag only when the release is no dry run",
      async () => {
        const release = await codeRelease(g, {
          live,
          liveTag: "site-16",
          code: await mainCode(),
        });
        const fields = {
          tag: "site-17",
          commit: release.commit,
          message: "site-17",
        };
        const remoteTags = async () =>
          await git(cwd, "ls-remote", "--tags", "origin");
        await git(repos.remote, "config", "receive.autogc", "false");

        expect(await publishRelease(g, { ...fields, dryRun: true })).toBe(
          false,
        );
        expect(await remoteTags()).toBe("");
        expect(await git(cwd, "tag", "-l")).toBe("");

        expect(await publishRelease(g, { ...fields, dryRun: false })).toBe(
          true,
        );
        expect(await remoteTags()).toContain("refs/tags/site-17");
      },
      SLOW,
    );
  });

  describe("deploy verdict", () => {
    const tag = async (name: string, commit: string, mode = "pick") =>
      await git(
        cwd,
        "tag",
        "-a",
        name,
        commit,
        "-m",
        tagMessage({
          tag: name,
          mode: mode as "pick",
          live: undefined,
          main: commit,
          picks: [],
        }),
      );

    it(
      "deploys a release that descends from the live one and refuses an old job",
      async () => {
        await tag("site-1", seed, "bootstrap");
        const next = await repos.commit(cwd, "page.txt", { text: "new\n" });
        await tag("site-2", next);

        expect(
          await deployVerdict(g, { tag: "site-2", live: "site-1" }),
        ).toMatchObject({ ok: true });
        expect(
          await deployVerdict(g, { tag: "site-1", live: "site-2" }),
        ).toMatchObject({
          ok: false,
          reason: stringContaining("does not descend from the live site-2"),
        });
        expect(
          await deployVerdict(g, { tag: "site-2", live: "site-2" }),
        ).toMatchObject({ ok: false });
      },
      SLOW,
    );

    it(
      "deploys without a live release only a bootstrap release",
      async () => {
        await tag("site-1", seed, "bootstrap");
        await tag("site-2", seed);

        expect(
          await deployVerdict(g, { tag: "site-1", live: undefined }),
        ).toMatchObject({ ok: true });
        expect(
          await deployVerdict(g, { tag: "site-2", live: undefined }),
        ).toMatchObject({ ok: false });
        expect(
          await deployVerdict(g, { tag: "site-2", live: "2.3.0" }),
        ).toMatchObject({ ok: false });
      },
      SLOW,
    );
  });
});

describe("liveVersion", () => {
  const api = (deployments: unknown, annotations: unknown = {}) => ({
    accountId: "acc",
    token: "t",
    worker: "zotlit-docs",
    fetch: (async (url: string) =>
      Response.json(
        url.endsWith("/deployments")
          ? { result: { deployments } }
          : { result: { annotations } },
      )) as typeof fetch,
  });

  it("reads the tag of the version that serves all traffic", async () => {
    expect(
      await liveVersion(
        api([{ versions: [{ version_id: "v1", percentage: 100 }] }], {
          "workers/tag": "site-3",
        }),
      ),
    ).toEqual({ versionId: "v1", tag: "site-3" });
  });

  it("refuses a deployment that splits traffic", async () => {
    await expect(
      liveVersion(
        api([
          {
            versions: [
              { version_id: "v1", percentage: 50 },
              { version_id: "v2", percentage: 50 },
            ],
          },
        ]),
      ),
    ).rejects.toThrow(/splits traffic/);
  });
});
