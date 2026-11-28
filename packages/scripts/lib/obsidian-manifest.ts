import { valid } from "semver";
import * as v from "valibot";

const semverSchema = v.pipe(
  v.string(),
  v.check((s) => valid(s) !== null, "must be a valid semver version"),
);

export const PluginManifestSchema = v.object({
  id: v.string(),
  name: v.string(),
  version: semverSchema,
  minAppVersion: semverSchema,
  description: v.string(),
  author: v.string(),
  authorUrl: v.optional(v.string()),
  fundingUrl: v.optional(
    v.union([v.string(), v.record(v.string(), v.string())]),
  ),
  isDesktopOnly: v.boolean(),
});

export function parseMinElectronVersion(data: any): string {
  return v.parse(semverSchema, data?.obsidian?.minElectronVersion);
}

const MobileFloorSchema = v.object({
  androidWebView: v.pipe(v.string(), v.regex(/^\d+$/)),
  ios: v.pipe(v.string(), v.regex(/^\d+\.\d+$/)),
});

export type MobileFloor = v.InferOutput<typeof MobileFloorSchema>;

export function parseMobileFloor(data: any): MobileFloor {
  return v.parse(MobileFloorSchema, data?.obsidian?.mobileFloor);
}

export function mobileFloorTargets(floor: MobileFloor): string[] {
  return [`chrome${floor.androidWebView}`, `safari${floor.ios}`];
}

export function parseManifest(data: any) {
  const {
    obsidian: { id, name, minAppVersion, fundingUrl, isDesktopOnly } = {},
    version,
    description,
    author,
    authorUrl,
  } = data;

  return v.parse(PluginManifestSchema, {
    id,
    name,
    version,
    minAppVersion: process.env.MIN_APP_VERSION ?? minAppVersion,
    description,
    author,
    authorUrl,
    fundingUrl,
    isDesktopOnly,
  });
}
