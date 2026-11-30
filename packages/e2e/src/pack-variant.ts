import { encodeIndex, parseIndex } from "@zotlit/resource-pack/format.ts";

export type PackVariant = "older" | "newer" | "damaged";

interface PackVariantPatch {
  readonly head: string;
  readonly flip: number;
}

const ENGINE_ENTRY = "sqlite-engine";

function variantVersion(version: string, variant: PackVariant): string {
  const release = version.split("-")[0]!;
  if (variant === "damaged") return version;
  if (variant === "older") {
    if (`${release}-0` === version)
      throw new Error(`${version} has no older version`);
    return `${release}-0`;
  }
  const parts = release.split(".");
  parts.push(String(Number(parts.pop()) + 1));
  return parts.join(".");
}

export function packVariantPatch(
  head: string,
  variant: PackVariant,
): PackVariantPatch {
  const index = parseIndex(new TextEncoder().encode(head));
  if (!index) throw new Error("The kept pack has no pack index");
  const entry = index.entries.find(({ name }) => name === ENGINE_ENTRY);
  if (!entry?.upstreamVersion)
    throw new Error(`The kept pack has no version of ${ENGINE_ENTRY}`);
  const upstreamVersion = variantVersion(entry.upstreamVersion, variant);
  const changed = encodeIndex({
    ...index,
    entries: index.entries.map((candidate) =>
      candidate === entry ? { ...entry, upstreamVersion } : candidate,
    ),
  });
  return {
    head: new TextDecoder().decode(changed),
    flip: entry.offset + Math.floor(entry.length / 2),
  };
}
