import { posix } from "node:path";

export interface NoticeSource {
  readonly path: string;
  readonly text: string;
  readonly license: string;
}

const OWN_HOLDER = /^(?:aidenlx|ZotLit)\b/iu;
const COMMENT = /^\s*(?:\/\/|\/?\*|#|<!--|--)/u;
const LICENSE_FILE = /LICEN[CS]E[^/]*$/u;
const ASSET_NOTICE = /\/NOTICE\.md$/u;
const COPYRIGHT_MARK =
  /(?:[Cc]opyright:?(?: *(?:\([Cc]\)|©)| (?=[A-Z\d]))|©)[ \d,–-]*(?:present, *)?/u;
const HOLDER_END = /[,.](?: |$)| and | \(| <| (?:MIT|BSD|ISC|Apache)\b.*$/u;
const SPDX = /(?<=SPDX-License-Identifier: *)[\w.+-]+/u;
const PORTED = /\b(?:adapted|ported) from\b/iu;
const NOTICE_PATH = /(?<![\w./(-])(?:apps|packages|patches)\/[\w@./+-]*[\w/]/gu;

const PACKAGE_ROOT = /^(?:apps|packages)\/[^/]+$/u;

const oneLine = (text: string) => text.replaceAll(/\s+/gu, " ").toLowerCase();

function copyrightHolders(line: string): string[] {
  return line
    .split(COPYRIGHT_MARK)
    .slice(1)
    .map((rest) =>
      rest.trim().replace(/^the /iu, "").split(HOLDER_END)[0]!.trim(),
    )
    .filter((holder) => !OWN_HOLDER.test(holder));
}

export function noticeErrors(
  notice: string,
  files: readonly string[],
  sources: Iterable<NoticeSource>,
): { attributions: number; errors: string[] } {
  const paths = [...new Set(notice.match(NOTICE_PATH))].map((path) =>
    path.replace(/\/$/u, ""),
  );
  const known = new Set(
    files.flatMap((file) => {
      const parts = file.split("/");
      return parts.map((_, end) => parts.slice(0, end + 1).join("/"));
    }),
  );
  const covering = paths.filter((path) => !PACKAGE_ROOT.test(path));
  const named = (file: string) =>
    covering.some((path) => file === path || file.startsWith(`${path}/`));
  const noticeText = oneLine(notice);
  const errors = paths
    .filter((path) => !known.has(path))
    .map((path) => `NOTICE names ${path}, which does not exist.`);
  let attributions = 0;
  for (const { path, text, license } of sources) {
    let reported = named(path);
    const assetNotice = ASSET_NOTICE.test(path);
    const everyLine = LICENSE_FILE.test(posix.basename(path));
    for (const [index, line] of text.split("\n").entries()) {
      const at = `${path}:${index + 1}`;
      const comment = everyLine || COMMENT.test(line);
      const holders = comment ? copyrightHolders(line) : [];
      const spdx = comment ? SPDX.exec(line)?.[0] : undefined;
      if (
        holders.length === 0 &&
        (spdx === undefined || spdx === license) &&
        !(comment && PORTED.test(line)) &&
        !(assetNotice && line.includes("third-party content"))
      )
        continue;
      attributions += 1;
      if (!reported) {
        reported = true;
        errors.push(
          `${at} has a third-party attribution, and NOTICE does not name the file or its folder. Add an entry with the source, its copyright line, its license and this path: ${line.trim()}`,
        );
      }
      for (const holder of holders)
        if (!noticeText.includes(oneLine(holder)))
          errors.push(
            `${at} names the copyright holder "${holder}", and NOTICE does not. Add the copyright line and the license of that source.`,
          );
    }
  }
  return { attributions, errors };
}
