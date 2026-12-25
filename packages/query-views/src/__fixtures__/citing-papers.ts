import { Effect, Layer } from "effect";
import { vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import type { LibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type {
  CitationPair,
  CitationPlace,
  CitingPaper,
  CitingPaperCounts,
} from "@zotlit/zotero-reads/contract/rpc.ts";

function held<Request, Answer>() {
  const reads: {
    readonly request: Request;
    readonly answer: (answer: Answer) => void;
    readonly fail: () => void;
  }[] = [];
  return {
    reads,
    run: (request: Request) =>
      Effect.callback<Answer, DbUnavailable>((resume) => {
        reads.push({
          request,
          answer: (answer) => resume(Effect.succeed(answer)),
          fail: () => resume(Effect.fail(DbUnavailable.make({ message: "" }))),
        });
      }),
    nth: (at: number) =>
      vi.waitFor(
        () => {
          const read = reads[at];
          if (!read) throw new Error(`read ${at} has not started`);
          return read;
        },
        { timeout: 3000 },
      ),
  };
}

export const counts = (
  of: Record<string, number>,
  settled = true,
): CitingPaperCounts => ({ counts: new Map(Object.entries(of)), settled, unreadPdfs: 0 });

export const mentionIn = (indexedKey: string): CitationPlace => ({
  _tag: "Mention",
  attachmentKey: `${indexedKey}P`,
  pageIndex: 0,
  pageLabel: null,
  text: { text: "", ranges: [] },
  anchor: {
    exact: "",
    prefix: "",
    suffix: "",
    hint: { kind: "pdf", pageIndex: 0 },
  },
  count: 1,
});

export const citing = (indexedKey: string): CitingPaper => ({
  indexedKey,
  title: indexedKey,
  place: mentionIn(indexedKey),
});

export function heldCitingPapers() {
  const counting = held<
    { readonly scope: LibraryScope | null; readonly papers: readonly string[] },
    CitingPaperCounts
  >();
  const listing = held<{ readonly paper: string }, readonly CitingPaper[]>();
  const placing = held<
    { readonly pairs: readonly CitationPair[] },
    readonly (CitationPlace | null)[]
  >();
  return {
    counting,
    listing,
    placing,
    layer: Layer.mock(ZoteroReads, {
      reads: stubService<ZoteroReadsApi>("ZoteroReadsApi", {
        CitingPaperCounts: counting.run as ZoteroReadsApi["CitingPaperCounts"],
        CitingPapers: listing.run as ZoteroReadsApi["CitingPapers"],
        CitationPlaces: placing.run as ZoteroReadsApi["CitationPlaces"],
      }),
    }),
  };
}
