import { readFileSync } from "node:fs";
import { join } from "node:path";

import { envNames } from "./env-schema.ts";

/**
 * The modules that hand a secret to the party that consumes it: a request
 * header, the PDF engine, a secret-storage record or a token codec.
 */
export const secretAdapters = [
  "packages/query-views/src/desktop/mcp/credentials.ts",
  "packages/web-library/src/api-client.ts",
  "packages/plugin-kernel/src/zotero-http.ts",
  "packages/obsidian-kit/src/obsidian-secret-storage.ts",
  "packages/plugin-services/src/desktop/local-server/obsidian-api.ts",
  "packages/plugin-services/src/desktop/zotero-files/companion-api-client.ts",
  "packages/plugin-services/src/obsidian/zotero-local-api/client.ts",
  "packages/plugin-services/src/core/attachment-file/zotero-storage.ts",
  "packages/plugin-services/src/core/attachment-file/webdav.ts",
  "packages/plugin-services/src/obsidian/zotero-local-api/write-authorization.ts",
  "packages/plugin-services/src/obsidian/zotero-writes/web-api-client.ts",
  "packages/account/src/obsidian/storage.ts",
  "packages/account/src/core/session-record.ts",
  "packages/account/src/core/oauth.ts",
  "packages/device-grant/src/oauth-requests.ts",
  "packages/account/src/core/api.ts",
  "packages/pdf-reader/src/core/engine/engine.ts",
  "packages/pdf-reader/src/obsidian/legacy-text.ts",
  "apps/obsidian/src/obsidian/zotero-reads/online-access.ts",
  "apps/zotero/src/kit/companion-api.ts",
  "apps/zotero/src/kit/obsidian-api-client.ts",
  "apps/zotero/src/kit/credential-store.ts",
  "apps/zotero/src/cloud/cloud-api.ts",
  "apps/zotero/src/cloud/phone-values.ts",
];

export const envLists = envNames(
  readFileSync(join(import.meta.dirname, "../../.env.schema"), "utf8"),
);

export const secretSinks = {
  /** The header names that carry a secret. */
  names: [
    "authorization",
    "proxy-authorization",
    "zotero-api-key",
    "x-api-key",
    "cookie",
  ],
  /** The calls that store a secret or put it into a header. */
  calls: ["setSecret", "bearerToken", "basicAuth"],
};

export const secretSinkFiles = [
  ...secretAdapters,
  // Forwards the Authorization header of Zotero, and unwraps no Redacted.
  "apps/zotero/src/storage/direct-upload.ts",
];

/** May unwrap Redacted, because failureFacts reads a redacted cause. */
export const researchTextAdapters = ["packages/shared/src/log-text.ts"];

export const researchTextExceptions = {
  "packages/shared/src/log-text.ts": "makes each LogText",
  "packages/shared/src/machine/machine.ts":
    "logs the names that the code of a machine gives its states and events",
  "packages/plugin-kernel/src/worker/effect-log-port.ts":
    "forwards the records of a worker, whose code is checked",
  "packages/obsidian-desktop/src/temp-sweep.ts":
    "logs the paths of the temp files that ZotLit makes on the user's device",
  "packages/e2e/src/**":
    "prints the results of a test run on the Fixture to the terminal",
} as const;

/** The plugin UI, whose logs stay on the user's device. */
export const researchTextUi = {
  files: [
    "packages/plugin-kernel/src/*.ts",
    "packages/query-views/src/{obsidian,desktop}/**",
    "packages/{annotations,citations,library-view,notes,template-workbench}/src/**",
    "packages/{account,device-grant,obsidian-desktop,obsidian-kit,obsidian-mobile,plugin-services,plugin-shell}/src/**",
    "packages/{pdf-reader,reader-feature}/src/**",
    "apps/obsidian/src/**",
  ],
  entries: [
    "apps/cloud-replica/src/index.ts",
    "apps/obsidian/src/worker/*-root.ts",
    "apps/obsidian/src/services/zotero-reads/worker.ts",
  ],
};

export const secretTestFiles = [
  "**/*.test.{ts,tsx}",
  "**/*.bench.ts",
  "**/__fixtures__/**",
  "**/__mocks__/**",
];
