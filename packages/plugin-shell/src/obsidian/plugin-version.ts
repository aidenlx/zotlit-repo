/** The version compiled into `main.js`. A development build writes a derived version into its manifest. */
export interface PluginBuild {
  readonly version: string;
  readonly development: boolean;
}

/**
 * Obsidian Sync Standard copies no file above 5 MB, so a device can receive the
 * `manifest.json` and `data.json` of an update and keep the `main.js` before it.
 */
export type VersionCheck =
  | { readonly kind: "match" }
  | { readonly kind: "development" }
  | {
      readonly kind: "mismatch";
      readonly running: string;
      readonly manifest: string;
    };

export function versionCheck(
  { version, development }: PluginBuild,
  manifest: string,
): VersionCheck {
  if (development) return { kind: "development" };
  return version === manifest
    ? { kind: "match" }
    : { kind: "mismatch", running: version, manifest };
}
