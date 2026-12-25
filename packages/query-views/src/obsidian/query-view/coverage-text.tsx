import type {
  CoverageSetting,
  SearchCoverageNote,
} from "#core/query-view/view-search.ts";
import type { NoReading } from "#core/search-input/citations-text.ts";
import { useAtomValue } from "@effect/atom-react";

import { READ_PDFS_ROW } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { SEARCH_INDEX_ROW } from "@zotlit/plugin-services/obsidian/item-lookup/search-component.ts";

import type { QueryViewDeps } from "./view.tsx";

import { SettingLink } from "#obsidian/setting-link.tsx";

export type PdfReadingDeps = Pick<QueryViewDeps, "pdfTexts" | "openSetting">;

const ROWS: Readonly<Record<CoverageSetting, string>> = {
  "read-pdfs": READ_PDFS_ROW,
  "search-index": SEARCH_INDEX_ROW,
};

export function useNoReading({ pdfTexts }: PdfReadingDeps): NoReading {
  const pdfs = useAtomValue(pdfTexts);
  return pdfs === null || pdfs._tag === "On" ? null : pdfs._tag;
}

export function CoverageText({
  note,
  openSetting,
}: {
  note: SearchCoverageNote;
  openSetting: QueryViewDeps["openSetting"];
}) {
  return (
    <>
      {note.text}
      {note.setting && (
        <SettingLink row={ROWS[note.setting]} openSetting={openSetting} />
      )}
    </>
  );
}
