import { describe, expect, it } from "vitest";

import type { ChangedFile } from "./try-section.ts";
import {
  changedMessageKeys,
  checkTrySection,
  interactionFiles,
  trySection,
} from "./try-section.ts";

const template = [
  "## Why",
  "",
  "<!-- The reason for the change. -->",
  "",
  "## 试用",
  "",
  "<!-- What is new, where to find it, how to try it, what to expect. -->",
  "",
  "## Validation",
  "",
].join("\n");

function paths(...names: string[]): ChangedFile[] {
  return names.map((filename) => ({ filename }));
}

describe("interactionFiles", () => {
  it("counts the Messages and the interface files of the shipped code", () => {
    expect(
      interactionFiles(
        paths(
          "messages/en.json",
          "apps/obsidian/src/obsidian/settings/tab.tsx",
          "packages/account/src/obsidian/account-row.tsx",
          "apps/reader/src/main.css",
        ),
      ),
    ).toHaveLength(4);
  });

  it("leaves out tests, tooling, docs and logic files", () => {
    expect(
      interactionFiles(
        paths(
          "packages/account/src/obsidian/account-row.test.tsx",
          "packages/e2e/src/journeys/account.tsx",
          "packages/scripts/lib/try-section.ts",
          "apps/docs/src/components/hero.tsx",
          "packages/account/src/core/sign-in-attempt.ts",
          ".github/workflows/ci.yml",
        ),
      ),
    ).toEqual([]);
  });
});

describe("interactionFiles on Messages", () => {
  it("leaves out a change of only docs site Messages", () => {
    expect(
      interactionFiles([
        { filename: "messages/en.json", messageKeys: ["docs_hero_title"] },
      ]),
    ).toEqual([]);
  });

  it("counts a change of a plugin Message beside docs site Messages", () => {
    expect(
      interactionFiles([
        {
          filename: "messages/zh-CN.json",
          messageKeys: ["docs_hero_title", "settings_log_open_file_name"],
        },
      ]),
    ).toEqual(["messages/zh-CN.json"]);
  });

  it("counts a Messages file whose keys were not read", () => {
    expect(interactionFiles([{ filename: "messages/en.json" }])).toEqual([
      "messages/en.json",
    ]);
  });
});

describe("changedMessageKeys", () => {
  it("names each top-level key whose value changed, came or went", () => {
    const before = JSON.stringify({
      docs_panel: [{ declarations: ["input count"], match: { a: "1" } }],
      kept: "same",
      gone: "x",
    });
    const after = JSON.stringify({
      docs_panel: [{ declarations: ["input count"], match: { a: "2" } }],
      kept: "same",
      added: "y",
    });
    expect(changedMessageKeys(before, after).sort()).toEqual([
      "added",
      "docs_panel",
      "gone",
    ]);
  });

  it("treats a missing file as empty", () => {
    expect(changedMessageKeys(undefined, '{"a":"1"}')).toEqual(["a"]);
  });
});

describe("trySection", () => {
  it("treats the untouched template as missing", () => {
    expect(trySection(template)).toBeUndefined();
  });

  it("treats a missing heading as missing", () => {
    expect(trySection("## Why\n\nbecause")).toBeUndefined();
  });

  it("reads the text up to the next heading", () => {
    const body = template.replace(
      "<!-- What is new, where to find it, how to try it, what to expect. -->",
      "Open the Account row and press Sign in.",
    );
    expect(trySection(body)).toBe("Open the Account row and press Sign in.");
  });
});

describe("checkTrySection", () => {
  it("fails an interface change whose description has no filled 试用 section", () => {
    const verdict = checkTrySection(template, paths("messages/en.json"));
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toMatch(/messages\/en\.json/);
  });

  it("passes an interface change with a filled 试用 section", () => {
    const body = template.replace(
      "<!-- What is new, where to find it, how to try it, what to expect. -->",
      "Press the new button.",
    );
    expect(checkTrySection(body, paths("messages/en.json")).ok).toBe(true);
  });

  it("passes a change with no interface file", () => {
    expect(checkTrySection("", paths("packages/db/src/schema.ts")).ok).toBe(
      true,
    );
  });
});
