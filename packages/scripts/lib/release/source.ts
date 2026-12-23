import { gt, valid } from "semver";

import type { Product } from "./lines.ts";
import { PRODUCTS } from "./lines.ts";

function latestVersion(
  product: Product,
  tags: Iterable<string>,
): string | undefined {
  const prefix = PRODUCTS[product].tagPrefix;
  let latest: string | undefined;
  for (const tag of tags) {
    if (!tag.startsWith(prefix)) continue;
    const version = tag.slice(prefix.length);
    if (valid(version) !== version) continue;
    if (latest === undefined || gt(version, latest)) latest = version;
  }
  return latest;
}

export function onBranchRelease(options: {
  product: Product;
  version: string;
  tags: Iterable<string>;
}): { ok: true } | { ok: false; reason: string } {
  const { product, version } = options;
  const latest = latestVersion(product, options.tags);
  if (latest === undefined || !gt(latest, version)) return { ok: true };
  return {
    ok: false,
    reason: `${product} ${version} is lower than ${latest}, which this branch released before. Release a version greater than ${latest} with pnpm release.`,
  };
}
