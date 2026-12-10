import { beforeEach, describe, expect, it, vi } from "vitest";

const { assetsFetch, ssrFetch, workerEnv } = vi.hoisted(() => {
  const assetsFetch = vi.fn();
  return {
    assetsFetch,
    ssrFetch: vi.fn(),
    workerEnv: {
      ASSETS: { fetch: assetsFetch },
      DOCS_LINE: "production",
      CF_VERSION_METADATA: {
        id: "v-1",
        tag: "production-e5047e548abc",
        timestamp: "2026-11-24T00:00:00Z",
      },
    },
  };
});

vi.mock("cloudflare:workers", () => ({ env: workerEnv }));
vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: ssrFetch },
  createServerEntry: (entry: unknown) => entry,
}));

import server from "./server.ts";

beforeEach(() => {
  vi.clearAllMocks();
  workerEnv.DOCS_LINE = "production";
  assetsFetch.mockResolvedValue(new Response("Not found", { status: 404 }));
  ssrFetch.mockResolvedValue(new Response("Rendered before assets exist"));
});

describe("global machine endpoint locale aliases", () => {
  it.each(
    [
      "/llms.txt",
      "/llms-full.txt",
      "/sitemap.xml",
      "/robots.txt",
      "/changelog/rss.xml",
    ].flatMap((path) => [path, `${path}/`]),
  )(
    "renders unprefixed %s when prerender has not written its asset",
    async (path) => {
      const response = await server.fetch(
        new Request(`https://zotlit.com${path}`),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe("Rendered before assets exist");
      expect(assetsFetch).toHaveBeenCalledOnce();
      expect(ssrFetch).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["/zh-CN/llms.txt", "/llms.txt"],
    ["/zh-cn/llms-full.txt/", "/llms-full.txt"],
    ["/zh-CN/sitemap.xml/", "/sitemap.xml"],
    ["/zh-cn/robots.txt/", "/robots.txt"],
    ["/en/changelog/rss.xml/", "/changelog/rss.xml"],
  ])(
    "redirects the explicit locale alias %s with its query",
    async (path, target) => {
      const response = await server.fetch(
        new Request(`https://zotlit.com${path}?keep=1&lang=fr`),
      );

      expect(response.status).toBe(308);
      expect(response.headers.get("location")).toBe(
        `https://zotlit.com${target}?keep=1&lang=fr`,
      );
      expect(assetsFetch).not.toHaveBeenCalled();
      expect(ssrFetch).not.toHaveBeenCalled();
    },
  );
});

describe("Markdown answers", () => {
  const page = "/docs/reference/functions-and-methods";
  const canonical = `<https://zotlit.com${page}>; rel="canonical"`;

  beforeEach(() => {
    assetsFetch.mockImplementation((request: Request) => {
      const { pathname } = new URL(request.url);
      const markdown =
        pathname.endsWith(".md") || pathname.startsWith("/llms.mdx/");
      return Promise.resolve(
        new Response(markdown ? "# Functions and methods" : "<html></html>", {
          headers: {
            "content-type": markdown
              ? "text/markdown; charset=utf-8"
              : "text/html; charset=utf-8",
          },
        }),
      );
    });
  });

  async function fetchPage(path: string, accept: string) {
    return server.fetch(
      new Request(`https://zotlit.com${path}`, {
        headers: { accept },
      }),
    );
  }

  it.each([
    ["a `.md` edition", `${page}.md`, "*/*"],
    ["a negotiated page", page, "text/markdown"],
    ["a Chinese fallback's edition", `/zh-CN${page}.md`, "*/*"],
  ])(
    "keeps %s out of the index and names its HTML page canonical",
    async (_, path, accept) => {
      const response = await fetchPage(path, accept);
      expect(response.headers.get("content-type")).toMatch(/^text\/markdown/);
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
      expect(response.headers.get("link")).toBe(canonical);
    },
  );

  it.each([
    ["HTML", "text/html"],
    ["Markdown", "text/markdown"],
  ])("marks a page's %s answer as varying by Accept", async (_, accept) => {
    const response = await fetchPage(page, accept);
    expect(response.headers.get("vary")).toMatch(/\bAccept\b/);
  });

  it("leaves the HTML answer indexable with no canonical header", async () => {
    const response = await fetchPage(page, "text/html");
    expect(response.headers.get("x-robots-tag")).toBeNull();
    expect(response.headers.get("link")).toBeNull();
  });

  it.each(["/", `${page}.md`])(
    "adds no Vary to %s, whose answer ignores Accept",
    async (path) => {
      const response = await fetchPage(path, "text/markdown");
      expect(response.headers.get("vary")).toBeNull();
    },
  );
});

describe("beta line", () => {
  it.each(["/docs/how-to/insert-citations", "/zh-CN/learn"])(
    "keeps the Worker's answer for %s out of the index",
    async (path) => {
      workerEnv.DOCS_LINE = "beta";
      const response = await server.fetch(
        new Request(`https://beta.zotlit.com${path}`),
      );
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
    },
  );
});

describe("version document", () => {
  it("names the live deployment without caching it", async () => {
    const response = await server.fetch(
      new Request("https://zotlit.com/version.json"),
    );
    expect(await response.json()).toEqual({
      tag: "production-e5047e548abc",
      versionId: "v-1",
      uploadedAt: "2026-11-24T00:00:00Z",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(assetsFetch).not.toHaveBeenCalled();
  });
});

describe("version URLs", () => {
  it("keeps a page served on a version URL out of the index", async () => {
    const response = await server.fetch(
      new Request(
        "https://0f1e2d3c-zotlit-docs.aidenlx.workers.dev/docs/how-to/insert-citations",
      ),
    );
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("lets the production host be indexed", async () => {
    const response = await server.fetch(
      new Request("https://zotlit.com/docs/how-to/insert-citations"),
    );
    expect(response.headers.get("x-robots-tag")).toBeNull();
  });
});

describe("clips", () => {
  const clip = "https://zotlit.com/img/learn/demo/step-1.mp4";
  const get = (headers: Record<string, string> = {}, url = clip) =>
    server.fetch(new Request(url, { headers }));

  beforeEach(() => {
    assetsFetch.mockImplementation(
      () =>
        new Response("0123456789", {
          headers: { "content-type": "video/mp4", etag: '"v1"' },
        }),
    );
  });

  it.each([
    ["bytes=0-1", "01", "bytes 0-1/10"],
    ["bytes=4-", "456789", "bytes 4-9/10"],
    ["bytes=8-99", "89", "bytes 8-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
  ])("answers %s with that part of the file", async (range, body, part) => {
    const response = await get({ range });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(part);
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(await response.text()).toBe(body);
  });

  it.each([
    {},
    { range: "bytes=0-1,4-5" },
    { range: "bytes=-" },
    { range: "bytes=0-1", "if-range": '"v0"' },
  ])("answers %o with the whole file", async (headers) => {
    const response = await get(headers as Record<string, string>);
    expect(response.status).toBe(200);
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(await response.text()).toBe("0123456789");
  });

  it.each(["bytes=10-", "bytes=-0"])(
    "refuses %s past the end",
    async (range) => {
      const response = await get({ range });
      expect(response.status).toBe(416);
      expect(response.headers.get("content-range")).toBe("bytes */10");
    },
  );

  it("ignores the range of a HEAD request", async () => {
    const response = await server.fetch(
      new Request(clip, { method: "HEAD", headers: { range: "bytes=0-1" } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-range")).toBeNull();
  });

  it.each([304, 404])("passes a %i answer through", async (status) => {
    assetsFetch.mockImplementation(() => new Response(null, { status }));
    expect((await get({ range: "bytes=0-1" })).status).toBe(status);
  });

  it("keeps a clip off the search index on every host but the canonical one", async () => {
    expect((await get()).headers.get("x-robots-tag")).toBeNull();
    const preview = await get({}, clip.replace("zotlit.com", "pr-1.example"));
    expect(preview.headers.get("x-robots-tag")).toBe("noindex");
  });
});
