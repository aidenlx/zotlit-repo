import type { CitationHoverRequest } from "#obsidian/citekey-navigation/index.ts";
import type { Effect, Option } from "effect";
import { Context } from "effect";
import type { HoverParent } from "obsidian";

import type { PopoverPart } from "./visits.ts";

export interface WorkHoverRequest extends Pick<
  CitationHoverRequest,
  "event" | "hoverParent" | "targetEl"
> {
  work:
    | { kind: "item"; indexedKey: string }
    | { kind: "citekey"; citekey: string }
    | { kind: "annotation"; annotationKey: string };
  open: (
    indexedKey: string,
    pane: Parameters<CitationHoverRequest["open"]>[1],
  ) => void;
  lead?: (part: PopoverPart) => void;
}

export interface CitationPopoverShape {
  readonly show: (request: CitationHoverRequest) => Effect.Effect<void>;
  readonly showWork: (request: WorkHoverRequest) => Effect.Effect<void>;
  readonly hide: (
    parent: HoverParent,
    targetEl?: HTMLElement,
  ) => Effect.Effect<void>;
}

export class CitationPopover extends Context.Service<
  CitationPopover,
  Option.Option<CitationPopoverShape>
>()("zotlit/citation-popover/CitationPopover") {}
