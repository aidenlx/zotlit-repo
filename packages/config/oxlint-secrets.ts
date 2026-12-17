import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OxlintOverride } from "oxlint";

import { envNames } from "./env-schema.ts";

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
];

export const envLists = envNames(
  readFileSync(join(import.meta.dirname, "../../.env.schema"), "utf8"),
);

/** The header names that carry a secret. */
const secretSinkNames = [
  "authorization",
  "proxy-authorization",
  "zotero-api-key",
  "x-api-key",
  "cookie",
];

/** The calls that store a secret or put it into a header. */
const secretSinkCalls = ["setSecret", "bearerToken", "basicAuth"];

const secretSinkFiles = [
  ...secretAdapters,
  // Forwards the Authorization header of Zotero, and unwraps no Redacted.
  "apps/zotero/src/storage/direct-upload.ts",
  "packages/scripts/lib/release/credentials.ts",
];

/** oxlint.repo.ts gives this to each package, so a new package has the rules from its first file. */
export const secretAtSource: OxlintOverride = {
  // Tests and fixtures build made-up secrets and read them back.
  files: ["**/src/**/*.{ts,tsx}"],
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
      { use: secretAdapters, ...envLists },
    ],
    "zotlit-boundaries/secret-sink": [
      "error",
      {
        use: secretSinkFiles,
        names: secretSinkNames,
        calls: secretSinkCalls,
      },
    ],
  },
};
