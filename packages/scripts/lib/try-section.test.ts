import { describe, expect, it } from "vitest";

import {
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

describe("interactionFiles", () => {
  it("counts the Messages and the interface files of the shipped code", () => {
    expect(
      interactionFiles([
        "messages/en.json",
        "apps/obsidian/src/obsidian/settings/tab.tsx",
        "packages/account/src/obsidian/account-row.tsx",
        "apps/reader/src/main.css",
      ]),
    ).toHaveLength(4);
  });

  it("leaves out tests, tooling, docs and logic files", () => {
    expect(
      interactionFiles([
        "packages/account/src/obsidian/account-row.test.tsx",
        "packages/e2e/src/journeys/account.tsx",
        "packages/scripts/lib/try-section.ts",
        "apps/docs/src/components/hero.tsx",
        "packages/account/src/core/sign-in-attempt.ts",
        ".github/workflows/ci.yml",
      ]),
    ).toEqual([]);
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
    const verdict = checkTrySection(template, ["messages/en.json"]);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toMatch(/messages\/en\.json/);
  });

  it("passes an interface change with a filled 试用 section", () => {
    const body = template.replace(
      "<!-- What is new, where to find it, how to try it, what to expect. -->",
      "Press the new button.",
    );
    expect(checkTrySection(body, ["messages/en.json"]).ok).toBe(true);
  });

  it("passes a change with no interface file", () => {
    expect(checkTrySection("", ["packages/db/src/schema.ts"]).ok).toBe(true);
  });
});
