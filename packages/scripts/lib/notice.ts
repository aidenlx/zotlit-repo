import { posix } from "node:path";

export interface NoticeSource {
  readonly path: string;
  readonly text: string;
}

const UNSHIPPED_PACKAGE =
  /^(?:apps\/cloud-replica|packages\/(?:cloud-testing|config|db-testing|e2e|electron-renderer|scripts))\//u;
const UNSHIPPED_FOLDER =
  /\/(?:__fixtures__|__mocks__|bench|docs|fixtures|policies|scripts|test|tests)\//u;
const UNSHIPPED_FILE =
  /\.(?:test|bench)\.\w+$|\.d\.[cm]?ts$|(?<!\/(?:LICENSE|NOTICE))\.mdx?$/u;

/** Whether a file is a source of a plugin, a pack or the Zotero Companion that users install. */
export function ships(path: string): boolean {
  return (
    /^(?:apps|packages)\//u.test(path) &&
    !UNSHIPPED_PACKAGE.test(path) &&
    !UNSHIPPED_FOLDER.test(path) &&
    !UNSHIPPED_FILE.test(path)
  );
}

const OWN_HOLDER = /^(?:aidenlx|ZotLit)\b/iu;
const OWN_LICENSE = "AGPL-3.0-or-later";
const COMMENT = /^\s*(?:\/\/|\/?\*|#|<!--|--)/u;
const LICENSE_FILE = /^(?:LICEN[CS]E|NOTICE)|\.LICEN[CS]E$/u;
const COPYRIGHT_MARK =
  /(?:[Cc]opyright:?(?: *(?:\([Cc]\)|©)| (?=[A-Z\d]))|©)[ \d,–-]*(?:present\b,? *)?/u;
const HOLDER_END = /[,.](?: |$)| and | \(| <| (?:MIT|BSD|ISC|Apache)\b.*$/u;
const SPDX = /(?<=SPDX-License-Identifier: *)[\w.+-]+/u;
const PORTED = /(?<=\b(?:adapted|ported) from ).*/iu;
const PROJECT_START = /^(?:the )?`?(?:https:\/\/github\.com\/)?/iu;
const REPOSITORY = /^[\w.-]+\/[\w.-]*\w/u;
const PROJECT_END = /[`,;(]| https?:| v?\d|\.(?: |$)/u;

const WRAPPED =
  /(?<=©|\([Cc]\)|\b(?:adapted|ported) from)[ \t]*\n[ \t]*(?:\/\/|\*|#)?[ \t]*/giu;

const oneLine = (text: string) => text.replaceAll(/\s+/gu, " ").toLowerCase();

function copyrightHolders(line: string): string[] {
  return line
    .split(COPYRIGHT_MARK)
    .slice(1)
    .map((rest) =>
      rest.trim().replace(/^the /iu, "").split(HOLDER_END)[0]!.trim(),
    );
}

function portedProject(line: string): string | undefined {
  const rest = PORTED.exec(line)?.[0].replace(PROJECT_START, "");
  if (rest === undefined) return undefined;
  return REPOSITORY.exec(rest)?.[0] ?? rest.split(PROJECT_END)[0]!.trim();
}

export function noticeErrors(
  notice: string,
  sources: Iterable<NoticeSource>,
): { attributions: number; errors: string[] } {
  const noticeText = oneLine(notice);
  const errors: string[] = [];
  let attributions = 0;
  for (const { path, text } of sources) {
    const everyLine = LICENSE_FILE.test(posix.basename(path));
    let named = false;
    let license: string | undefined;
    for (const line of text.replaceAll(WRAPPED, " ").split("\n")) {
      if (!everyLine && !COMMENT.test(line)) continue;
      const spdx = SPDX.exec(line)?.[0];
      if (spdx !== undefined && spdx !== OWN_LICENSE) license = spdx;
      const project = portedProject(line);
      for (const name of [
        ...copyrightHolders(line),
        ...(project === undefined ? [] : [project]),
      ]) {
        named = true;
        if (OWN_HOLDER.test(name)) continue;
        attributions += 1;
        if (name === "" || !noticeText.includes(oneLine(name)))
          errors.push(
            `${path} credits "${name}", and NOTICE does not. Add an entry with the project, its version, its copyright line and its license: ${line.trim()}`,
          );
      }
    }
    if (license !== undefined && !named)
      errors.push(
        `${path} is under ${license} and names no copyright holder. Add the copyright line of its source to the file and to NOTICE.`,
      );
  }
  return { attributions, errors };
}
