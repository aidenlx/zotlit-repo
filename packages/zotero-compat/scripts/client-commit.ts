import manifest from "@zotlit/zotero-data/package.json" with { type: "json" };

const TREE = "https://github.com/zotero/zotero/tree/";

export const CLIENT_COMMIT = manifest.upstreams
  .find((url) => url.startsWith(TREE))!
  .slice(TREE.length);
