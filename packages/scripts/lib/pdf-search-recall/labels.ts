import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import type {
  LineFacts,
  PageFacts,
  PageStructureRecord,
} from "@zotlit/db/pdf-record";

const LABELS_SHA256 =
  "49c147b78a7b13f644738d91ebd5b6251d233d074a8ce12fda04a8b02875fea5";

const RETIRED_PANEL = "final";

export type Language = "en" | "zh" | "ja" | "ko";

const ROLE_OF_LABEL_NUMBER = [
  "text",
  "heading",
  "heading",
  "caption",
  "table",
  "footnote",
  "furniture",
  "formula",
  "list item",
  "picture",
] as const;

export type Role = (typeof ROLE_OF_LABEL_NUMBER)[number] | "reference";

export interface LabelledLine {
  readonly place: number;
  readonly role: Role;
  readonly hidden: boolean;
  readonly facts: LineFacts;
}

export interface LabelledPdf {
  readonly code: string;
  readonly language: Language;
  readonly record: PageStructureRecord;
  readonly pages: readonly (readonly LabelledLine[])[];
}

export interface LabelSources {
  readonly excluded: string;
  readonly records?: string | undefined;
  readonly hidden?: string | undefined;
}

interface Source {
  readonly partition: string;
  readonly editions: readonly {
    readonly code: string;
    readonly language: Language;
  }[];
}

interface PageLabels {
  readonly layout: readonly number[];
  readonly headings: readonly (readonly [
    title: string,
    level: number,
    lines: readonly number[],
  ])[];
}

const REFERENCE_HEADING =
  /^[\P{L}\p{N}]*(?:references|bibliography|works cited|literature cited|参考文献|參考文獻|引用文献|文献リスト|文献|참고\s*문헌)\P{L}*$/iu;

const readJson = <Value>(path: string): Value =>
  JSON.parse(readFileSync(path, "utf8")) as Value;

export const withEachLineShown = (page: PageFacts): PageFacts =>
  page.status === "read"
    ? {
        ...page,
        lines: page.lines.map((line) => ({ ...line, clipped: false })),
      }
    : page;

export function readLabels(
  path: string,
  { excluded, records, hidden }: LabelSources,
): LabelledPdf[] {
  const excludedCodes = new Set(
    readFileSync(excluded, "utf8").split(/\s+/u).filter(Boolean),
  );
  if (excludedCodes.size === 0)
    throw new Error(`${excluded} names no PDF. Give the list of excluded PDFs`);
  const bytes = readFileSync(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== LABELS_SHA256)
    throw new Error(
      `${path} is not the archive of multilingual-20261226: its SHA-256 is ${sha256}`,
    );
  const files = JSON.parse(bytes.toString("utf8")) as Record<string, string>;
  const json = <Value>(name: string) => JSON.parse(files[name]!) as Value;
  const unpacked = (name: string) =>
    gunzipSync(Buffer.from(json<string>(name), "base64")).toString("utf8");
  const hiddenLines =
    hidden === undefined
      ? {}
      : readJson<Record<string, [page: number, line: number][]>>(hidden);
  const recordOf = (code: string): PageStructureRecord => {
    const other = records && join(records, `${code}.json`);
    if (other !== undefined && existsSync(other)) return readJson(other);
    // The records of the archive are of version 3, which has no `clipped`.
    const record = JSON.parse(
      unpacked(`records/${code}.json.gz`),
    ) as PageStructureRecord;
    return { ...record, pages: record.pages.map(withEachLineShown) };
  };
  return unpacked("delivery/sources.jsonl.gz")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Source)
    .filter(({ partition }) => partition === RETIRED_PANEL)
    .flatMap(({ editions }) => editions)
    .filter(({ code }) => !excludedCodes.has(code))
    .map(({ code, language }) => {
      const record = recordOf(code);
      const { pages: labels } = json<{ readonly pages: readonly PageLabels[] }>(
        `labels/${code}.json`,
      );
      return {
        code,
        language,
        record,
        pages: labelledPages(record, labels, {
          code,
          hidden: new Set(
            hiddenLines[code]?.map(([page, line]) => `${page} ${line}`),
          ),
        }),
      };
    });
}

function labelledPages(
  { pages }: PageStructureRecord,
  labels: readonly PageLabels[],
  { code, hidden }: { readonly code: string; readonly hidden: Set<string> },
): LabelledLine[][] {
  let inReferences = false;
  return pages.map((page, pageIndex) => {
    const { layout, headings } = labels[pageIndex]!;
    const lines = page.status === "read" ? page.lines : [];
    if (lines.length !== layout.length)
      throw new Error(
        `Page ${pageIndex + 1} of ${code} has ${lines.length} lines and ${layout.length} labels`,
      );
    const titles = new Map(
      headings.flatMap(([title, , [first]]) =>
        first === undefined ? [] : [[first, title] as const],
      ),
    );
    return lines.map((facts, place) => {
      const title = titles.get(place);
      if (title !== undefined) inReferences = REFERENCE_HEADING.test(title);
      const role = ROLE_OF_LABEL_NUMBER[layout[place]!]!;
      return {
        place,
        facts,
        hidden: hidden.has(`${pageIndex} ${place}`),
        role:
          inReferences && (role === "text" || role === "list item")
            ? "reference"
            : role,
      };
    });
  });
}
