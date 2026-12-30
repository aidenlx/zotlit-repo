import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ParseResult } from "vite";

export interface LicenceFallback {
  readonly package: string;
  readonly version: string;
  readonly file: string;
  readonly source: string;
}

export interface BundledPackage {
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  readonly license: string | undefined;
  readonly repository: string | undefined;
}

export const NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";

const LICENCE_MANIFEST = join(
  import.meta.dirname,
  "../../../../licences/manifest.json",
);
const LICENCE_FILE =
  /^(?:license|licence|copying)(?:-[\w-]+)?(?:\.(?:md|txt))?$/i;
const isNoticeFile = (name: string) => name.toLowerCase().startsWith("notice");

function packageDirOf(moduleId: string): string | undefined {
  const path = moduleId.split("?", 1)[0]!.replaceAll("\\", "/");
  const at = path.lastIndexOf("/node_modules/");
  if (at < 0) return undefined;
  const rest = path.slice(at + "/node_modules/".length).split("/");
  const depth = rest[0]?.startsWith("@") ? 2 : 1;
  return `${path.slice(0, at)}/node_modules/${rest.slice(0, depth).join("/")}`;
}

/** The third-party packages that hold `files`, in the order of their folders. */
export function bundledPackages(
  files: Iterable<string>,
): Promise<BundledPackage[]> {
  const dirs = new Set([...files].flatMap((id) => packageDirOf(id) ?? []));
  return Promise.all(
    [...dirs].toSorted().map(async (dir) => {
      const { name, version, license, repository } = JSON.parse(
        await readFile(join(dir, "package.json"), "utf8"),
      ) as {
        name: string;
        version: string;
        license?: string;
        repository?: string | { url: string };
      };
      return {
        dir,
        name,
        version,
        license,
        repository:
          typeof repository === "object" ? repository.url : repository,
      };
    }),
  );
}

const headingOf = ({ name, version, license }: BundledPackage) =>
  `${name} ${version} (${license ?? "see below"})`;

/** A failure for each package of `packages` that `text`, the content of the shipped `file`, does not name. */
export function missingNotices(
  file: string,
  { packages, text }: { packages: readonly BundledPackage[]; text: string },
): string[] {
  const lines = new Set(text.split("\n"));
  return packages
    .filter((each) => !lines.has(headingOf(each)))
    .map(
      ({ name, version }) =>
        `${file} bundles ${name} ${version} and does not hold its licence notice`,
    );
}

async function licenceTexts(
  { dir, name, version }: BundledPackage,
  { file, manifest }: { readonly file: string; readonly manifest: string },
): Promise<string[] | string> {
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .toSorted();
  const read = (paths: readonly string[]) =>
    Promise.all(paths.map((path) => readFile(path, "utf8")));
  const notices = await read(
    files.filter(isNoticeFile).map((each) => join(dir, each)),
  );
  const licences = files.filter((each) => LICENCE_FILE.test(each));
  if (licences.length > 0)
    return [
      ...(await read(licences.map((each) => join(dir, each)))),
      ...notices,
    ];
  const fallbacks = (
    JSON.parse(await readFile(manifest, "utf8")) as LicenceFallback[]
  ).filter((entry) => entry.package === name);
  const fallback = fallbacks.find((entry) => entry.version === version);
  if (fallback)
    return [
      ...(await read([join(dirname(manifest), fallback.file)])),
      ...notices,
    ];
  if (fallbacks.length === 0)
    return `${file} bundles ${name} ${version}, which ships no licence file; add one to ${manifest}`;
  return `${file} bundles ${name} ${version}, and the licence manifest holds the licence verified for ${fallbacks.map((entry) => entry.version).join(", ")}: verify the licence of ${version} and update ${manifest}`;
}

export const isLegalComment = ({ value }: { value: string }) =>
  value.startsWith("!") || /@license|@preserve/.test(value);

/** The notice of `packages` and of the legal `comments` in the code that holds them. Packages with one text share it. */
export async function bundledNotice(
  file: string,
  {
    packages,
    comments,
    manifest = LICENCE_MANIFEST,
  }: {
    readonly packages: readonly BundledPackage[];
    readonly comments: ParseResult["comments"];
    readonly manifest?: string;
  },
): Promise<{ notice: string; failures: string[] }> {
  const failures: string[] = [];
  const headings = new Map<string, string[]>();
  for (const each of packages) {
    const texts = await licenceTexts(each, { file, manifest });
    if (typeof texts === "string") {
      failures.push(texts);
      continue;
    }
    const text = texts.map((part) => part.trim()).join("\n\n");
    const heading = [headingOf(each), each.repository ?? []].flat().join("\n");
    headings.set(text, [...(headings.get(text) ?? []), heading]);
  }
  const legal = [
    ...new Set(
      comments.filter(isLegalComment).map(({ value }) => value.trim()),
    ),
  ];
  const notice = [
    "This file bundles these packages under their own licences:",
    ...[...headings].map(([text, of]) => `${of.join("\n")}\n\n${text}`),
    ...(legal.length > 0
      ? ["The bundled code carries these notices:", ...legal]
      : []),
  ].join("\n\n");
  return { notice: `${notice}\n`, failures };
}

export const noticeComment = (notice: string) =>
  `/*\n${notice.replaceAll("*/", "*\\/")}*/\n`;
