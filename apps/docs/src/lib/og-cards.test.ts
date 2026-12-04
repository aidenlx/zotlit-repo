import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { getPackageRoot } from "@zotlit/scripts/package-roots";

import { scanContent } from "./content-scan.ts";
import { ogCards } from "./og-cards.ts";
import { docsPageTitle, ogImageUrl } from "./shared.ts";

const frontmatter = Schema.Struct({
  title: Schema.String,
  searchTitle: Schema.optional(Schema.String),
});
const decodeFrontmatter = Schema.decodeUnknownSync(frontmatter);

describe("docs OG cards", () => {
  it("title each card with the page's own title", async () => {
    const packageRoot = getPackageRoot(import.meta.filename);
    const cards = await ogCards(packageRoot);
    const pages = scanContent(packageRoot).docs.map((page) => ({
      url: ogImageUrl("docs", { slugs: page.slugs }),
      data: decodeFrontmatter(page.frontmatter),
    }));
    expect(pages.some(({ data }) => data.searchTitle !== undefined)).toBe(true);
    for (const { url, data } of pages) {
      expect(cards.get(url)?.title, url).toBe(docsPageTitle(data));
    }
  });

  it("give each Chinese edition a card with its own title", async () => {
    const packageRoot = getPackageRoot(import.meta.filename);
    const cards = await ogCards(packageRoot);
    const chinese = scanContent(packageRoot, { locale: "zh-CN" }).docs;
    expect(chinese.length).toBeGreaterThan(0);
    for (const page of chinese) {
      const url = ogImageUrl("docs", { slugs: page.slugs, locale: "zh-CN" });
      const data = decodeFrontmatter(page.frontmatter);
      expect(cards.get(url)?.title, url).toBe(docsPageTitle(data));
    }
    const native = new Set(chinese.map(({ slugs }) => slugs.join("/")));
    const english = scanContent(packageRoot).docs;
    const fallback = english.find(({ slugs }) => !native.has(slugs.join("/")));
    expect(fallback).toBeDefined();
    expect(
      cards.has(
        ogImageUrl("docs", { slugs: fallback!.slugs, locale: "zh-CN" }),
      ),
    ).toBe(false);
  });
});
