import { Result, Schema, SchemaIssue } from "effect";
import { gt, valid } from "semver";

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

type ManifestField = keyof typeof PluginManifestSchema.Type;

/** The place of each manifest field in the package.json of a plugin app, and the value to write there. */
const SOURCE_FIELDS: Record<
  ManifestField,
  { readonly path: string; readonly write: string }
> = {
  id: { path: "obsidian.id", write: "the plugin id as a string" },
  name: { path: "obsidian.name", write: "the plugin name as a string" },
  version: { path: "version", write: "a semver version, such as 2.3.0" },
  minAppVersion: {
    path: "obsidian.minAppVersion",
    write: "the oldest supported Obsidian version, such as 1.15.1",
  },
  description: {
    path: "description",
    write: "what the plugin does, as a string",
  },
  author: { path: "author", write: "the name of the author as a string" },
  authorUrl: { path: "authorUrl", write: "a URL as a string, or remove it" },
  fundingUrl: {
    path: "obsidian.fundingUrl",
    write:
      "a URL as a string, or an object that gives a URL string for each label, or remove it",
  },
  isDesktopOnly: { path: "obsidian.isDesktopOnly", write: "true or false" },
};

function manifestFields(data: unknown): Record<ManifestField, unknown> {
  const read = (name: ManifestField) =>
    SOURCE_FIELDS[name].path.split(".").reduce(field, data);
  return {
    id: read("id"),
    name: read("name"),
    version: read("version"),
    minAppVersion: read("minAppVersion"),
    description: read("description"),
    author: read("author"),
    authorUrl: read("authorUrl"),
    fundingUrl: read("fundingUrl"),
    isDesktopOnly: read("isDesktopOnly"),
  };
}

export function parseManifest(data: unknown) {
  const fields = manifestFields(data);
  return Schema.decodeUnknownSync(PluginManifestSchema)({
    ...fields,
    minAppVersion: process.env.MIN_APP_VERSION ?? fields.minAppVersion,
  });
}

// The text rules below follow dist/lib/rules/validateManifest.js of
// eslint-plugin-obsidianmd 0.5.1, which follows the Obsidian community scanner.
// Its id rules are off by default, so they are not here.

function nameErrors(name: string): string[] {
  const lower = name.toLowerCase();
  const errors: string[] = [];
  if (lower.includes("obsidian"))
    errors.push('remove the word "Obsidian" from the name.');
  else if (
    lower.includes("obsi") ||
    lower.includes("sidian") ||
    lower.startsWith("ob")
  )
    errors.push(
      'write a name that does not start with "ob" and has no "obsi" or "sidian", which are parts of "Obsidian".',
    );
  if (lower.includes("plugin"))
    errors.push('remove the word "Plugin" from the name.');
  return errors;
}

const SELF_REFERENCE =
  /\b(?:this\s+(?:obsidian\s+)?(?:plugin|tool|extension|add-?on|mod)\b|an?\s+(?:obsidian\s+)?plugin\s+(?:that|for|to|which)\b|the\s+plugin\s+\w)/i;
const DESCRIPTION_MIN_LENGTH = 10;
const DESCRIPTION_MAX_LENGTH = 250;

function descriptionErrors(description: string, name: unknown): string[] {
  const trimmed = description.trim();
  const lower = trimmed.toLowerCase();
  const errors: string[] = [];
  if (lower.includes("obsidian"))
    errors.push('remove the word "Obsidian" from the description.');
  if (SELF_REFERENCE.test(description))
    errors.push(
      'write what the plugin does, without words such as "this plugin" or "a plugin that".',
    );
  if (trimmed.length < DESCRIPTION_MIN_LENGTH)
    errors.push(
      `write a description of at least ${DESCRIPTION_MIN_LENGTH} characters.`,
    );
  if (description.length > DESCRIPTION_MAX_LENGTH)
    errors.push(
      `write a description of at most ${DESCRIPTION_MAX_LENGTH} characters; it has ${description.length}.`,
    );
  if (!/[.!?]$/.test(trimmed))
    errors.push('end the description with ".", "!" or "?".');
  const start = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (start !== "" && lower.startsWith(start))
    errors.push(
      "start the description with what the plugin does, not with the plugin name.",
    );
  return errors;
}

const standardIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * What is wrong with the manifest fields in the package.json of a plugin app.
 * The type check of our code knows each API of `obsidianTypes`, so an older
 * `minAppVersion` lets code call an API that the oldest supported Obsidian does
 * not have.
 */
export function manifestSourceErrors({
  file,
  data,
  obsidianTypes,
}: {
  readonly file: string;
  readonly data: unknown;
  readonly obsidianTypes: string;
}): string[] {
  const fields = manifestFields(data);
  const errors: string[] = [];
  const report = (name: ManifestField, messages: readonly string[]) => {
    for (const message of messages)
      errors.push(`${file}: ${SOURCE_FIELDS[name].path}: ${message}`);
  };

  const decoded = Schema.decodeUnknownResult(PluginManifestSchema)(fields, {
    errors: "all",
  });
  const refused = new Set(
    Result.isFailure(decoded)
      ? standardIssues(decoded.failure.issue).issues.map(
          ({ path }) => path?.[0] as ManifestField,
        )
      : [],
  );
  for (const name of refused)
    report(name, [`write ${SOURCE_FIELDS[name].write}.`]);

  const { name, description, minAppVersion } = fields;
  if (typeof name === "string") report("name", nameErrors(name));
  if (typeof description === "string")
    report("description", descriptionErrors(description, name));
  if (
    typeof minAppVersion === "string" &&
    valid(minAppVersion) !== null &&
    gt(obsidianTypes, minAppVersion)
  )
    report("minAppVersion", [
      `write ${obsidianTypes} or later, or use older obsidian types in the catalog of pnpm-workspace.yaml. The type check reads the types of Obsidian ${obsidianTypes}, so it accepts an API that Obsidian ${minAppVersion} does not have.`,
    ]);
  return errors;
}
