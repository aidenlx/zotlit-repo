import { Schema } from "effect";

import { regex } from "@zotlit/config/regex";
import { workLabel } from "@zotlit/plugin-kernel/item-summary.ts";
import { basename } from "@zotlit/plugin-kernel/vault-path.ts";
import type { CompanionNoAnswer } from "@zotlit/plugin-services/core/zotero-files/companion-no-answer.ts";
import { PaperLink } from "@zotlit/plugin-services/core/zotero-writes/paper-link.ts";
import type { PaperLinkReason } from "@zotlit/plugin-services/core/zotero-writes/paper-link.ts";
import type {
  CompletePaperDetailsResponse,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";
import { INDEXED_KEY_RE } from "@zotlit/zotero-types/keys";

const IndexedKey = Schema.String.check(Schema.isPattern(INDEXED_KEY_RE));

const WayName = Schema.Literals([
  "recognize",
  "identifier",
  "existing",
  "title",
]);
export type WayName = typeof WayName.Type;

export type Way =
  | { readonly name: "recognize" }
  | { readonly name: "identifier"; readonly text: string }
  | { readonly name: "existing"; readonly paperKey: string }
  | { readonly name: "title"; readonly title: string };

export type WayBlock =
  | "needs-computer"
  | "zotero-closed"
  | "no-companion"
  | "local-api-disabled"
  | "zotero-too-old"
  | "read-only"
  | "no-permission";

export type WayBlocks = Readonly<Record<WayName, WayBlock | null>>;

export interface WayChoices {
  readonly available: readonly WayName[];
  readonly blocked: readonly {
    readonly block: WayBlock;
    readonly ways: readonly WayName[];
  }[];
}

export function wayChoices(blocks: WayBlocks): WayChoices {
  const ways =
    blocks.recognize === null
      ? WayName.literals
      : WayName.literals.toReversed();
  const byBlock = Map.groupBy(ways, (way) => blocks[way]);
  return {
    available: byBlock.get(null) ?? [],
    blocked: [...byBlock].flatMap(([block, blocked]) =>
      block === null ? [] : [{ block, ways: blocked }],
    ),
  };
}

export type FailureReason =
  | PaperLinkReason
  | Extract<CompletePaperDetailsResponse, { status: "failed" }>["reason"]
  | CompanionNoAnswer["reason"];

export type UndoRefusal =
  | PaperLinkReason
  | Extract<UndoPaperDetailsResponse, { status: "refused" }>["reason"]
  | CompanionNoAnswer["reason"];

export const GivenPaper = Schema.Struct({
  attachmentKey: IndexedKey,
  way: WayName,
  paper: Schema.Struct({
    key: IndexedKey,
    title: Schema.String,
    byline: Schema.String,
  }),
  renamedTo: Schema.NullOr(Schema.String),
  undo: Schema.NullOr(
    Schema.Union([
      Schema.TaggedStruct("Companion", {}),
      Schema.TaggedStruct("Link", { link: PaperLink }),
    ]),
  ),
});
export type GivenPaper = typeof GivenPaper.Type;

export type Run =
  | { readonly _tag: "Working"; readonly way: WayName }
  | {
      readonly _tag: "Failed";
      readonly way: WayName;
      readonly reason: FailureReason;
    }
  | {
      readonly _tag: "Given";
      readonly given: GivenPaper;
      readonly undo: "ready" | "running" | { readonly refused: UndoRefusal };
    }
  | { readonly _tag: "Undone"; readonly given: GivenPaper };

export interface PaperlessFile {
  readonly attachmentKey: string;
  readonly libraryID: number;
  readonly groupID: number | null;
  readonly title: string;
  readonly paper: { readonly key: string; readonly title: string } | null;
}

export type FormRun = Extract<Run, { _tag: "Working" | "Failed" | "Undone" }>;

export type Screen =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "NotInLibrary" }
  | { readonly _tag: "HasPaper"; readonly title: string }
  | {
      readonly _tag: "Form";
      readonly file: PaperlessFile;
      readonly blocks: WayBlocks;
      readonly run: FormRun | null;
    }
  | ({ readonly _tag: "Result" } & Omit<
      Extract<Run, { _tag: "Given" }>,
      "_tag"
    >);

export function screenOf(
  file: PaperlessFile | null,
  blocks: WayBlocks,
  run: Run | null,
): Screen {
  if (run?._tag === "Given")
    return { _tag: "Result", given: run.given, undo: run.undo };
  if (file === null) return { _tag: "NotInLibrary" };
  const isLibraryBehindRun =
    run?._tag === "Working" ||
    (run?._tag === "Undone" && run.given.paper.key === file.paper?.key);
  if (file.paper !== null && !isLibraryBehindRun)
    return { _tag: "HasPaper", title: file.paper.title };
  return { _tag: "Form", file, blocks, run };
}

const FILE_EXTENSION = regex("\\.(?:pdf|epub)$", "i");
const PATH_PREFIX = regex("^(?:storage|attachments):");

export function titleOfFile(title: string | null, path: string | null): string {
  const name =
    title?.trim() ||
    basename((path ?? "").replace(PATH_PREFIX, "").replaceAll("\\", "/"));
  return name.replace(FILE_EXTENSION, "");
}

export function recognizedPaper({
  attachmentKey,
  way,
  answer: { parent, filename, renamed, canUndo },
}: {
  attachmentKey: string;
  way: WayName;
  answer: Extract<CompletePaperDetailsResponse, { status: "done" }>;
}): GivenPaper {
  const label = workLabel(
    {
      creators: parent.creators.map((creator) => ({
        ...creator,
        fieldMode: 0,
      })),
      primaryCreatorType: parent.creators[0]?.creatorType ?? null,
    },
    { date: parent.date },
  );
  return {
    attachmentKey,
    way,
    paper: {
      key: parent.key,
      title: parent.title,
      byline: [label?.byline, parent.publicationTitle]
        .filter(Boolean)
        .join(" · "),
    },
    renamedTo: renamed ? filename : null,
    undo: canUndo ? { _tag: "Companion" } : null,
  };
}
