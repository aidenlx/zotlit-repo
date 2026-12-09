import { describe, expect, it } from "vitest";

import {
  changedMessageKeys,
  planPreview,
  previewComment,
  previewCommentMarker,
} from "./preview-pages.ts";

describe("planPreview", () => {
  it("maps content files to their pages, Chinese editions under /zh-CN", () => {
    const plan = planPreview(
      [
        {
          path: "apps/docs/content/docs/how-to/import.mdx",
          status: "modified",
        },
        {
          path: "apps/docs/content/docs/how-to/import.zh-CN.mdx",
          status: "modified",
        },
        { path: "apps/docs/content/docs/index.mdx", status: "modified" },
        { path: "apps/docs/content/blog/hello.md", status: "deleted" },
        { path: "apps/docs/content/learn/first-note.mdx", status: "added" },
      ],
      [],
    );
    expect(plan).toEqual({
      pages: [
        { path: "/blog/hello", removed: true },
        { path: "/docs", removed: false },
        { path: "/docs/how-to/import", removed: false },
        { path: "/learn/first-note", removed: false },
        { path: "/zh-CN/docs/how-to/import", removed: false },
      ],
      screenshots: false,
      unmapped: [],
    });
  });

  it("asks for screenshots when a component, layout or the home page changes", () => {
    expect(
      planPreview(
        [{ path: "apps/docs/src/components/banner.tsx", status: "modified" }],
        [],
      ),
    ).toEqual({
      pages: [{ path: "/", removed: false }],
      screenshots: true,
      unmapped: [],
    });
    expect(
      planPreview(
        [
          {
            path: "apps/docs/src/routes/_home/privacy.tsx",
            status: "modified",
          },
        ],
        [],
      ),
    ).toEqual({
      pages: [{ path: "/privacy", removed: false }],
      screenshots: true,
      unmapped: [],
    });
  });

  it("maps changed site messages to the pages that show them", () => {
    const plan = planPreview(
      [],
      [
        { locale: "en", key: "docs_home_hero_title" },
        { locale: "zh-CN", key: "docs_privacy_intro" },
        { locale: "en", key: "plugin_settings_title" },
      ],
    );
    expect(plan.pages.map(({ path }) => path)).toEqual(["/", "/zh-CN/privacy"]);
    expect(plan.screenshots).toBe(true);
  });

  it("lists a docs file outside every page, and ignores files outside the docs site", () => {
    const plan = planPreview(
      [
        {
          path: "apps/docs/content/docs/reference/_partial.mdx",
          status: "modified",
        },
        { path: "packages/annotations/src/index.ts", status: "modified" },
      ],
      [],
    );
    expect(plan).toEqual({
      pages: [],
      screenshots: false,
      unmapped: ["apps/docs/content/docs/reference/_partial.mdx"],
    });
  });
});

describe("changedMessageKeys", () => {
  it("returns the keys whose value was added, changed or removed", () => {
    expect(
      changedMessageKeys(
        "en",
        { a: "same", b: "old", c: "gone" },
        { a: "same", b: "new", d: "added" },
      ).map(({ key }) => key),
    ).toEqual(["b", "c", "d"]);
  });
});

describe("previewComment", () => {
  it("links each page on the live line and on the preview", () => {
    const body = previewComment({
      plan: {
        pages: [{ path: "/docs/x", removed: false }],
        screenshots: true,
        unmapped: [],
      },
      line: "production",
      previewUrl: "https://pr-7-zotlit-docs.example.workers.dev/",
      commit: "abc123",
      screenshotsUrl: "https://github.com/o/r/actions/runs/1/artifacts/2",
    });
    expect(body.startsWith(previewCommentMarker)).toBe(true);
    expect(body).toContain(
      "| `/docs/x` | [live](https://zotlit.com/docs/x) | [preview](https://pr-7-zotlit-docs.example.workers.dev/docs/x) |",
    );
    expect(body).toContain(
      "Screenshots of the live and preview pages: https://github.com/o/r/actions/runs/1/artifacts/2",
    );
  });
});
