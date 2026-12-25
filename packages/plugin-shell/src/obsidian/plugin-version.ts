import compare from "semver/functions/compare";
import valid from "semver/functions/valid";

/** The version compiled into `main.js`. A development build writes a derived version into its manifest. */
export interface PluginBuild {
  readonly version: string;
  readonly development: boolean;
}

/**
 * Obsidian Sync Standard copies no file above 5 MB, so a device can receive the
 * `manifest.json` and `data.json` of an update and keep the `main.js` before it.
 * Only that older build stops: after a Repair on one device writes its older
 * version into the synced manifest, a device with newer code still starts.
 */
export type VersionCheck =
  | { readonly kind: "match" }
  | { readonly kind: "newer" }
  | { readonly kind: "unknown" }
  | { readonly kind: "development" }
  | {
      readonly kind: "older";
      readonly running: string;
      readonly manifest: string;
    };

export function versionCheck(
  { version, development }: PluginBuild,
  manifest: string,
): VersionCheck {
  if (development) return { kind: "development" };
  if (valid(manifest) === null) return { kind: "unknown" };
  const order = compare(version, manifest);
  if (order < 0) return { kind: "older", running: version, manifest };
  return { kind: order === 0 ? "match" : "newer" };
}
