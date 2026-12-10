import { defineConfig } from "oxlint";

import baseConfig, {
  dateGlobals,
  datePattern,
  zustandPattern,
  itemQuerySchemaPaths,
  nodeAllowed,
  nonEffectConfig,
  parentImportPattern,
} from "@zotlit/config/oxlint";
import { shadcnLintPlugin } from "@zotlit/config/oxlint-plugin-code";

const drawings = [
  "src/components/landing/replica/**",
  "src/components/logo.tsx",
  "src/lib/og-card.tsx",
];

export default defineConfig({
  extends: [nonEffectConfig],
  plugins: [...(baseConfig.plugins ?? []), "nextjs"],
  jsPlugins: [...(baseConfig.jsPlugins ?? []), shadcnLintPlugin],
  settings: {
    shadcn: {
      themeImports: ["^fumadocs-ui/", "^shadcn/"],
      note: "The tokens and rules are in apps/docs/DESIGN.md; the components are in apps/docs/registry.json.",
    },
  },
  rules: {
    "shadcn/no-restyle": [
      "error",
      {
        allow: ["layout"],
        contracts: [{ pattern: "^TextLink$", allow: ["layout", "typography"] }],
      },
    ],
    "shadcn/no-raw-colors": "error",
    "shadcn/no-arbitrary-values": [
      "error",
      { allow: ["layout", "transition-*"] },
    ],
    "shadcn/no-inline-styles": "error",
    "shadcn/no-unknown-classes": ["error", { allow: ["not-prose"] }],
    "shadcn/require-static-classes": "error",
    // This TanStack app keeps only the framework-neutral image check.
    "nextjs/google-font-display": "off",
    "nextjs/google-font-preconnect": "off",
    "nextjs/inline-script-id": "off",
    "nextjs/next-script-for-ga": "off",
    "nextjs/no-assign-module-variable": "off",
    "nextjs/no-async-client-component": "off",
    "nextjs/no-before-interactive-script-outside-document": "off",
    "nextjs/no-css-tags": "off",
    "nextjs/no-document-import-in-page": "off",
    "nextjs/no-duplicate-head": "off",
    "nextjs/no-head-element": "off",
    "nextjs/no-head-import-in-document": "off",
    "nextjs/no-html-link-for-pages": "off",
    "nextjs/no-img-element": "error",
    "nextjs/no-page-custom-font": "off",
    "nextjs/no-script-component-in-head": "off",
    "nextjs/no-styled-jsx-in-document": "off",
    "nextjs/no-sync-scripts": "off",
    "nextjs/no-title-in-document-head": "off",
    "nextjs/no-typos": "off",
    "nextjs/no-unwanted-polyfillio": "off",
    // One React root hydrates the site, so its useId ids match.
    "no-restricted-imports": [
      "error",
      {
        patterns: [parentImportPattern, datePattern, zustandPattern],
        paths: itemQuerySchemaPaths,
      },
    ],
  },
  overrides: [
    // The docs site is not plugin code, so the plugin's Node bans do not apply.
    nodeAllowed(["**/*"]),
    {
      files: ["src/**"],
      rules: {
        "no-restricted-globals": [
          "error",
          {
            ...dateGlobals,
            globals: [
              ...dateGlobals.globals,
              {
                name: "fetch",
                message:
                  "Read data through TanStack Query with Start's integration (https://tanstack.com/start/latest/docs/framework/react/guide/tanstack-query): queryOptions whose queryFn calls a createServerFn. A server function reads an outside API through the shared stale-while-revalidate cache.",
              },
            ],
          },
        ],
      },
    },
    {
      // The shared stale-while-revalidate cache is the one caller of outside APIs (AGENTS.md, Outside APIs).
      files: ["src/lib/swr-cache.ts"],
      rules: { "no-restricted-globals": ["error", dateGlobals] },
    },
    {
      // Build-time Node code: the media upload and the OG card's font loader.
      files: ["src/lib/media-store.ts", "src/lib/og-card.tsx"],
      rules: { "no-restricted-globals": ["error", dateGlobals] },
    },
    {
      // The kit components own the look that the call-site rules guard (DESIGN.md).
      files: ["src/components/ui/**"],
      rules: {
        "shadcn/no-restyle": "off",
        "shadcn/no-arbitrary-values": "off",
        "shadcn/require-static-classes": "off",
      },
    },
    {
      // Replicas and brand drawings take sizes and colours from what they draw (DESIGN.md).
      files: drawings,
      rules: {
        "shadcn/no-arbitrary-values": "off",
        "shadcn/no-inline-styles": "off",
        "shadcn/no-raw-colors": "off",
      },
    },
    {
      // The site chrome sets computed sizes inline.
      files: [
        "src/layouts/**",
        "src/components/banner.tsx",
        "src/components/language-banner.tsx",
      ],
      rules: { "shadcn/no-inline-styles": "off" },
    },
    {
      // The build-time card and skill readers are plain synchronous Node code that throws on bad frontmatter.
      files: ["src/lib/agent-skills.ts", "src/lib/og-cards.ts"],
      rules: { "effecttsgo/schema-sync": "off" },
    },
    {
      // TanStack Router signals notFound() and redirect() by throwing non-Error objects.
      files: ["src/**"],
      rules: { "typescript/only-throw-error": "off" },
    },
    {
      // Date adapter: fumadocs gives each page's last commit as a Date, and the feed library takes a Date.
      files: ["src/lib/date-adapter.ts", "src/lib/date-adapter.test.ts"],
      rules: {
        "effecttsgo/global-date": "off",
        "no-restricted-globals": "off",
        "typescript/no-restricted-types": "off",
      },
    },
    {
      // Safari ships no Temporal, and these date helpers also run in the reader's browser.
      files: [
        "src/lib/browser-dates.ts",
        "src/components/docs-last-updated.tsx",
      ],
      rules: {
        "effecttsgo/global-date": "off",
        "no-restricted-globals": "off",
        "typescript/no-restricted-types": "off",
      },
    },
    {
      // Codegen scripts read src/ by relative path; the @/ alias resolves only for the bundler.
      files: ["scripts/**"],
      rules: {
        "no-restricted-imports": ["error", { patterns: [datePattern] }],
      },
    },
  ],
  ignorePatterns: [
    // Generated code and build output.
    "src/routeTree.gen.ts",
    ".cloudflare/**",
    ".tanstack/**",
  ],
});
