import { describe, expect, it } from "vitest";

import { parseDocsSiteUrl } from "./docs-site-url.ts";

describe("parseDocsSiteUrl", () => {
  it("links a build with no DOCS_SITE_URL to zotlit.com", () => {
    expect(parseDocsSiteUrl(undefined)).toBe("https://zotlit.com");
    expect(parseDocsSiteUrl("")).toBe("https://zotlit.com");
  });

  it("gives the origin that the release line sets", () => {
    expect(parseDocsSiteUrl("https://beta.zotlit.com")).toBe(
      "https://beta.zotlit.com",
    );
    expect(parseDocsSiteUrl("https://beta.zotlit.com/")).toBe(
      "https://beta.zotlit.com",
    );
  });

  it("rejects a value that is not an absolute address", () => {
    expect(() => parseDocsSiteUrl("beta.zotlit.com")).toThrow(
      "DOCS_SITE_URL must be an absolute origin",
    );
  });

  it("rejects an address with a path", () => {
    expect(() => parseDocsSiteUrl("https://zotlit.com/docs")).toThrow(
      "DOCS_SITE_URL must be an origin with no path",
    );
  });
});
