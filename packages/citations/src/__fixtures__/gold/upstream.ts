import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { pinnedFile } from "@zotlit/config/pinned-file";

export const styles = [
  "apa",
  "chicago-author-date",
  "chicago-author-date-de",
  "chicago-notes-bibliography",
  "china-national-standard-gb-t-7714-2015-author-date",
  "china-national-standard-gb-t-7714-2015-numeric",
  "deutsche-gesellschaft-fur-psychologie",
  "elsevier-harvard",
  "gengo-kenkyu-journal-of-the-linguistic-society-of-japan",
  "harvard-cite-them-right",
  "ieee",
  "iso690-author-date-fr",
  "modern-language-association",
  "nature",
  "nlm-citation-sequence",
  "sist02",
];
const locales = ["en-US", "en-GB", "de-DE", "fr-FR", "ja-JP", "zh-CN", "ko-KR"];
const raw = "https://raw.githubusercontent.com";
const styleRoot = `${raw}/citation-style-language/styles/aacbd108c10dcefc7a0bf8c3280fd26fcb472eff`;
const localeRoot = `${raw}/citation-style-language/locales/770274395f4f320ddd2e901a0e015b7892f0ebda`;
const citeproc = `${raw}/zotero/zotero/18bb4a88b4ebbd2a992f78b0973e467dbb4b3fd9/chrome/content/zotero/xpcom/citeproc.js`;
const styleUrl = (name: string) => `${styleRoot}/${name}.csl`;
const localeUrl = (name: string) => `${localeRoot}/locales-${name}.xml`;
const files = [citeproc, ...styles.map(styleUrl), ...locales.map(localeUrl)];
const lock = new URL("upstream.lock.json", import.meta.url);
const cache = resolve(
  import.meta.dirname,
  "../../../node_modules/.cache/citation-gold",
);

export async function writeLock() {
  const hashes = await Promise.all(
    files.map(async (url) => {
      const response = await fetch(url);
      if (!response.ok)
        throw new Error(`${url} answers HTTP ${response.status}`);
      const sha256 = createHash("sha256")
        .update(new Uint8Array(await response.arrayBuffer()))
        .digest("hex");
      return [url, sha256] as const;
    }),
  );
  await writeFile(
    lock,
    `${JSON.stringify(Object.fromEntries(hashes), null, 2)}\n`,
  );
}

export async function readUpstream() {
  const hashes = JSON.parse(await readFile(lock, "utf8")) as Record<
    string,
    string
  >;
  const texts = new Map(
    await Promise.all(
      files.map(async (url) => {
        const sha256 = hashes[url];
        if (!sha256)
          throw new Error(
            `Missing SHA-256 for ${url}. Run citation-gold lock.`,
          );
        const path = await pinnedFile({ url, sha256 }, { cache });
        return [url, await readFile(path, "utf8")] as const;
      }),
    ),
  );
  return {
    citeproc: texts.get(citeproc)!,
    styles: new Map(styles.map((name) => [name, texts.get(styleUrl(name))!])),
    locales: new Map(
      locales.map((name) => [name, texts.get(localeUrl(name))!]),
    ),
  };
}

export type Upstream = Awaited<ReturnType<typeof readUpstream>>;
