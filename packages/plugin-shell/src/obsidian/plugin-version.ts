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
 * After a Repair, the device keeps the version that the manifest named, and
 * the build stays `repaired` until it reaches that version.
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
    }
  | {
      readonly kind: "repaired";
      readonly running: string;
      readonly required: string;
      /** A prerelease comes through BRAT; the community directory lists only releases. */
      readonly listed: boolean;
    };

/** The key in Obsidian's local storage of this vault, which Sync does not copy. */
export const repairedFromKey = (id: string) => `${id}-repaired-from`;

interface Version {
  readonly core: readonly [number, number, number];
  readonly pre: readonly (number | string)[];
}

function everyChar(text: string, test: (char: string) => boolean): boolean {
  if (text === "") return false;
  for (const char of text) if (!test(char)) return false;
  return true;
}

const isDigit = (char: string) => char >= "0" && char <= "9";

const isDigits = (text: string) => everyChar(text, isDigit);

const isNumber = (text: string) =>
  isDigits(text) && (text === "0" || !text.startsWith("0"));

const isIdentifier = (text: string) =>
  everyChar(
    text,
    (char) =>
      char === "-" ||
      isDigit(char) ||
      (char >= "a" && char <= "z") ||
      (char >= "A" && char <= "Z"),
  );

/** `MAJOR.MINOR.PATCH[-pre]`, without a regular expression, which the start would build on each load. */
function parseVersion(text: string): Version | undefined {
  const dash = text.indexOf("-");
  const core = (dash < 0 ? text : text.slice(0, dash)).split(".");
  const pre = dash < 0 ? [] : text.slice(dash + 1).split(".");
  if (core.length !== 3 || !core.every(isNumber)) return undefined;
  if (!pre.every((id) => isIdentifier(id) && (!isDigits(id) || isNumber(id))))
    return undefined;
  const [major, minor, patch] = core.map(Number) as [number, number, number];
  return {
    core: [major, minor, patch],
    pre: pre.map((id) => (isDigits(id) ? Number(id) : id)),
  };
}

function compareIds(a: number | string, b: number | string): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Semantic Versioning order: a prerelease comes before its release. */
function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++)
    if (a.core[i] !== b.core[i]) return a.core[i]! - b.core[i]!;
  if (a.pre.length === 0 || b.pre.length === 0)
    return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const order = compareIds(a.pre[i]!, b.pre[i]!);
    if (order !== 0) return order;
  }
  return a.pre.length - b.pre.length;
}

/** `repairedFrom` is the stored value of `repairedFromKey`. */
export function versionCheck(
  { version, development }: PluginBuild,
  manifest: string,
  repairedFrom: unknown = null,
): VersionCheck {
  if (development) return { kind: "development" };
  const running = parseVersion(version);
  if (running === undefined) return { kind: "unknown" };
  const listed = parseVersion(manifest);
  const order =
    listed === undefined ? undefined : compareVersions(running, listed);
  if (order !== undefined && order < 0)
    return { kind: "older", running: version, manifest };
  if (typeof repairedFrom === "string") {
    const required = parseVersion(repairedFrom);
    if (required && compareVersions(running, required) < 0)
      return {
        kind: "repaired",
        running: version,
        required: repairedFrom,
        listed: running.pre.length === 0,
      };
  }
  if (order === undefined) return { kind: "unknown" };
  return { kind: order === 0 ? "match" : "newer" };
}
