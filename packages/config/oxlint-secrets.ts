import { join } from "node:path";
import type { OxlintOverride } from "oxlint";

/**
 * The modules that hand a secret to the party that consumes it: a request
 * header, the PDF engine, a secret-storage record or a token codec.
 */
const secretAdapters = [
  "packages/web-library/src/api-client.ts",
  "packages/plugin-kernel/src/zotero-http.ts",
  "packages/obsidian-kit/src/obsidian-secret-storage.ts",
  "packages/plugin-services/src/obsidian/zotero-local-api/client.ts",
  "packages/plugin-services/src/core/attachment-file/zotero-storage.ts",
  "packages/plugin-services/src/core/attachment-file/webdav.ts",
  "packages/plugin-services/src/obsidian/zotero-local-api/write-authorization.ts",
  "packages/account/src/obsidian/storage.ts",
  "packages/account/src/core/session-record.ts",
  "packages/account/src/core/oauth.ts",
  "packages/account/src/core/api.ts",
  "packages/pdf-reader/src/core/engine/engine.ts",
  "packages/pdf-reader/src/obsidian/legacy-text.ts",
  "apps/zotero/src/cloud/zotero-port.ts",
  "apps/zotero/src/cloud/cloud-api.ts",
  "apps/zotero/src/cloud/password-field.ts",
  "apps/zotero/src/storage/direct-upload.ts",
];

/**
 * The env items that hold a secret. This repository has no env schema, so the
 * list names each secret that its code reads from the environment.
 */
export const envSecrets = [
  "RELEASE_REPO_TOKEN",
  "ZOTERO_API_KEY",
  "ZOTLIT_E2E_CLOUD_PASSWORD",
];

export const secretAtSource: OxlintOverride = {
  // Tests and fixtures build made-up secrets and read them back.
  files: ["src/**/*.{ts,tsx}"],
  excludeFiles: [
    "**/*.test.{ts,tsx}",
    "**/*.browser-test.ts",
    "**/*.bench.ts",
    "**/__fixtures__/**",
    "**/__fixtures__.ts",
    "**/__mocks__/**",
  ],
  jsPlugins: [join(import.meta.dirname, "oxlint-plugin-boundaries.ts")],
  rules: {
    "zotlit-boundaries/secret-at-source": [
      "error",
      { use: secretAdapters, envSecrets },
    ],
  },
};
