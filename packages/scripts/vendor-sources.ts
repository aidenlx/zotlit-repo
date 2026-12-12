import type { VendoredSource } from "#vendor-upstream";

import { driftSkip } from "#drift-skip";
import { currentBranch } from "#site-checkout";
import { daySuffixes } from "#vendor-upstream";

const skipDrift = driftSkip(currentBranch(import.meta.dirname));

export const SOURCES: Readonly<Record<string, VendoredSource>> = {
  "zotero-schema": {
    repository: "zotero/zotero-schema",
    dest: "packages/zotero-types/zotero-schema",
    paths: ["schema.json"],
    next: "Regenerate the item shapes: pnpm --filter @zotlit/zotero-types generate:fields (and the other generate:* scripts of that package).",
  },
  "zotero-client": {
    repository: "zotero/zotero",
    dest: "packages/zotero-compat/zotero-client",
    paths: [
      "app/assets/multilocale.txt",
      "chrome/content/zotero/xpcom/isbn.js",
      "resource/schema/dateFormats.json",
    ],
    extracts: {
      "day-suffixes.json": {
        source:
          "the date.daySuffixes entry of chrome/locale/*/zotero/zotero.properties",
        build: daySuffixes,
      },
    },
    next: "Finish the update with pnpm --filter @zotlit/zotero-compat update-client <commit>: it regenerates the client data, lists the ports to compare and runs the tests.",
  },
  "pdfjs-dist": {
    repository: "zotero-plugin-dev/zotero-pdfjs-types",
    dest: "packages/pdfjs-dist",
    paths: ["types"],
    next: "Check the Companion types: pnpm lint:files apps/zotero.",
  },
  "cloud-contract": {
    repository: "aidenlx/zotlit-cloud",
    checkout: "zotlit-cloud",
    ...(skipDrift !== undefined && { skipDrift }),
    dest: "packages/cloud-contract/zotlit-cloud",
    paths: ["packages/contract/LICENSE", "packages/contract/src"],
    next: "Check the contract: turbo run test --filter=@zotlit/cloud-contract, then pnpm lint.",
  },
};
