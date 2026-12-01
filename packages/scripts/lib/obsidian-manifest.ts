import { Schema } from "effect";
import { valid } from "semver";

const semverSchema = Schema.String.check(
  Schema.makeFilter(
    (s: string) => valid(s) !== null || "must be a valid semver version",
  ),
);

export const PluginManifestSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.mutableKey(semverSchema),
  minAppVersion: semverSchema,
  description: Schema.String,
  author: Schema.String,
  authorUrl: Schema.optional(Schema.String),
  fundingUrl: Schema.optional(
    Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)]),
  ),
  isDesktopOnly: Schema.Boolean,
});

export function parseMinElectronVersion(data: any): string {
  return Schema.decodeUnknownSync(semverSchema)(
    data?.obsidian?.minElectronVersion,
  );
}

const MobileFloorSchema = Schema.Struct({
  androidWebView: Schema.String.check(Schema.isPattern(/^\d+$/)),
  ios: Schema.String.check(Schema.isPattern(/^\d+\.\d+$/)),
});

export type MobileFloor = typeof MobileFloorSchema.Type;

export function parseMobileFloor(data: any): MobileFloor {
  return Schema.decodeUnknownSync(MobileFloorSchema)(
    data?.obsidian?.mobileFloor,
  );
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

  return Schema.decodeSync(PluginManifestSchema)({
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
