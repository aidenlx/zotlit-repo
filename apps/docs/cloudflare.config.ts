import { bindings, defineConfig } from "cf/config";

const docsLines = {
  production: {
    name: "zotlit-docs",
    domains: ["zotlit.com", "zotlit.aidenlx.site"],
    previewUrls: true,
  },
  beta: {
    name: "zotlit-docs-beta",
    domains: ["beta.zotlit.com"],
    previewUrls: false,
  },
} as const;

export default defineConfig((ctx) => {
  const docsLine = ctx.mode === "beta" ? "beta" : "production";
  const { name, domains, previewUrls } = docsLines[docsLine];
  return {
    worker: {
      name: ctx.isPreview ? docsLines.production.name : name,
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      entrypoint: "./src/server.ts",
      workersDev: false,
      previewUrls,
      observability: {
        enabled: true,
      },
      assets: {
        htmlHandling: "drop-trailing-slash",
        // Only the page sections and the clips. A `!` pattern keeps a request with
        // no asset from the Worker, so the Markdown editions of these sections have
        // no such pattern: a missing changelog edition uses the pre-release fallback.
        runWorkerFirst: [
          "/zh-CN/docs",
          "/zh-CN/docs/*",
          "/zh-CN/changelog",
          "/zh-CN/changelog/*",
          "/zh-CN/blog",
          "/zh-CN/blog/*",
          "/zh-CN/learn",
          "/zh-CN/learn/*",
          "/docs",
          "/docs/*",
          "/changelog",
          "/changelog/*",
          "/blog",
          "/blog/*",
          "/learn",
          "/learn/*",
          "/img/*.mp4",
          "!/changelog/rss.xml",
        ],
      },
      domains: ctx.isPreview ? [] : [...domains],
      env: {
        DOCS_LINE: bindings.text(docsLine),
        ...(ctx.isPreview ? {} : { GITHUB_TOKEN: bindings.secret() }),
        CF_VERSION_METADATA: bindings.versionMetadata(),
        ASSETS: bindings.assets(),
      },
    },
  };
});
