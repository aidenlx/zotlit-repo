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
  authorUrl: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  fundingUrl: Schema.optionalKey(
    Schema.UndefinedOr(
      Schema.Union([
        Schema.String,
        Schema.Record(Schema.String, Schema.String),
      ]),
    ),
  ),
  isDesktopOnly: Schema.Boolean,
});

function field(data: unknown, name: string): unknown {
  return typeof data === "object" && data !== null
    ? Reflect.get(data, name)
    : undefined;
}

export function parseMinElectronVersion(data: unknown): string {
  return Schema.decodeUnknownSync(semverSchema)(
    field(field(data, "obsidian"), "minElectronVersion"),
  );
}

const MobileFloorSchema = Schema.Struct({
  androidWebView: Schema.String.check(Schema.isPattern(/^\d+$/)),
  ios: Schema.String.check(Schema.isPattern(/^\d+\.\d+$/)),
});

export type MobileFloor = typeof MobileFloorSchema.Type;

export function parseMobileFloor(data: unknown): MobileFloor {
  return Schema.decodeUnknownSync(MobileFloorSchema)(
    field(field(data, "obsidian"), "mobileFloor"),
  );
}

export function mobileFloorTargets(floor: MobileFloor): string[] {
  return [`chrome${floor.androidWebView}`, `safari${floor.ios}`];
}

export function parseManifest(data: unknown) {
  const obsidian = field(data, "obsidian");

  return Schema.decodeUnknownSync(PluginManifestSchema)({
    id: field(obsidian, "id"),
    name: field(obsidian, "name"),
    version: field(data, "version"),
    minAppVersion:
      process.env.MIN_APP_VERSION ?? field(obsidian, "minAppVersion"),
    description: field(data, "description"),
    author: field(data, "author"),
    authorUrl: field(data, "authorUrl"),
    fundingUrl: field(obsidian, "fundingUrl"),
    isDesktopOnly: field(obsidian, "isDesktopOnly"),
  });
}
