import type { Image, Nodes, Root } from "mdast";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { MediaManifest, MediaSize } from "./media-store.ts";
import { manifestFile, readManifest, webpSize } from "./media-store.ts";

function images(node: Nodes, visit: (image: Image) => void) {
  if (node.type === "image") visit(node);
  if ("children" in node)
    for (const child of node.children) images(child, visit);
}

function localSize(packageRoot: string, path: string): MediaSize | undefined {
  const file = join(packageRoot, "public", path);
  return existsSync(file) ? webpSize(readFileSync(file)) : undefined;
}

export function remarkMediaImages({
  packageRoot,
  manifest = () => readManifest(packageRoot),
}: {
  packageRoot: string;
  manifest?: () => MediaManifest;
}) {
  return () => (tree: Root) => {
    const entries = manifest();
    images(tree, (node) => {
      if (!node.url.startsWith("/img/")) return;
      const path = decodeURI(node.url);
      const entry = entries[path];
      const size =
        entry?.width !== undefined && entry.height !== undefined
          ? { width: entry.width, height: entry.height }
          : localSize(packageRoot, path);
      if (!size) {
        throw new Error(
          `${node.url}: ${manifestFile} has no entry for this image and public${path} is not a WebP file. Upload it with pnpm --filter @zotlit/docs upload:media.`,
        );
      }
      node.data ??= {};
      node.data.hProperties = {
        ...node.data.hProperties,
        src: node.url,
        width: String(size.width),
        height: String(size.height),
      };
    });
  };
}
