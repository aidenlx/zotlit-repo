import type { CitationLookupObservation } from "#obsidian/citation-index/service.ts";
import type {
  CitationKeyState,
  DocumentCitations,
  PresentedCitation,
} from "#obsidian/citation-text/present.ts";
import type {
  CitationNavigation,
  HoverPreferences,
} from "#obsidian/citekey-navigation/index.ts";
import type {
  ElementCitation,
  ElementInput,
} from "#worker/citation-index/scan-note.ts";
import { EditorView } from "@codemirror/view";
import { Effect, Layer, Option } from "effect";
import type { MarkdownPostProcessorContext } from "obsidian";
import { MarkdownRenderChild, setTooltip } from "obsidian";

import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import {
  Workspace,
  workspaceTrigger,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { renderProfileRecovery } from "@zotlit/obsidian-kit/profile-recovery.ts";
import {
  rerenderReadingViewsIn,
  retireReadingSurface,
} from "@zotlit/obsidian-kit/reading-surface.ts";
import type { SectionRange } from "@zotlit/obsidian-kit/reading-view.ts";
import {
  LiveSections,
  isDraftMarkdown,
  markdownViewOf,
  sectionRange,
} from "@zotlit/obsidian-kit/reading-view.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { heldResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import type { CitationLookupAnswer } from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import type { SectionCitation } from "./render.ts";
import { plainSection, replaceCitations, renderedSection } from "./render.ts";

import { citationSettings } from "#core/citation-index/settings.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { CitationParse } from "#obsidian/citation-parse/service.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import {
  citationContent,
  citationElement,
  citationKeyStates,
  citationState,
  citationStateHooks,
  citedWorks,
  citekeyState,
  literalKeyStateOf,
  presentedCitationEqual,
  sectionCoordinates,
  readingKeys,
} from "#obsidian/citation-text/present.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";
import { liveCitations } from "#obsidian/citekey-editor/decorate.ts";
import { editorPreview } from "#obsidian/citekey-editor/preview.ts";
import { CitekeyEditor } from "#obsidian/citekey-editor/service.ts";
import {
  attachCitationHover,
  attachCitationNavigation,
  attachClosedCitationGestures,
  hoverPreferences,
  markCitationClick,
} from "#obsidian/citekey-navigation/index.ts";
import "./style.css";

import {
  noteProfileFailureText,
  profileSwitchPath,
} from "#obsidian/pandoc/document-presentation.ts";

function editorBlock(view: EditorView, widget: HTMLElement, el: HTMLElement) {
  const { doc } = view.state;
  const from = view.posAtDOM(widget);
  const cell = el.closest<HTMLTableCellElement>("td, th");
  const row = cell?.closest("tr");
  if (!cell || !row || !widget.matches(".cm-table-widget"))
    return { from, to: view.lineBlockAt(from).to };
  const index = row.rowIndex;
  const line = doc.line(doc.lineAt(from).number + index + Number(index > 0));
  const text = line.text.trimStart();
  let start = text.startsWith("|") ? 1 : 0;
  let column = 0;
  for (let i = start; i <= text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (i < text.length && text[i] !== "|") continue;
    if (column === cell.cellIndex) {
      const offset = line.to - text.length;
      return { from: offset + start, to: offset + i };
    }
    column++;
    start = i + 1;
  }
}

interface LiveBlock {
  view: EditorView;
  range: SectionRange;
}

interface PlacedCitation {
  element: HTMLElement;
  renderedNodes: readonly ChildNode[];
  shown: PresentedCitation | string;
  states: readonly CitationKeyState[];
  navigation: CitationNavigation;
  diagnostic: string | undefined;
}

interface HeldSection {
  rebuilt: boolean;
  citations: readonly SectionCitation[];
  lookup: CitationLookupObservation;
  placed: PlacedCitation[];
}

function shownEqual(
  left: PresentedCitation | string,
  right: PresentedCitation | string,
): boolean {
  if (typeof left === "string" || typeof right === "string") {
    return left === right;
  }
  return presentedCitationEqual(left, right);
}

function setProfileDiagnostic(
  element: HTMLElement,
  diagnostic: string | undefined,
): void {
  if (diagnostic === undefined) {
    element.removeAttribute("aria-label");
    delete element.dataset["citationPresentationError"];
    return;
  }
  element.dataset["citationPresentationError"] = "profile";
  setTooltip(element, diagnostic);
}

export const layerCitekeyReading = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* PluginHost;
    const vault = yield* Vault;
    const metadata = yield* MetadataCache;
    const workspace = yield* Workspace;
    const settings = yield* PluginSettings;
    const citationText = yield* CitationText;
    const citationLookup = yield* CitationLookup;
    const citationPopover = yield* CitationPopover;
    const citekeyEditor = yield* CitekeyEditor;
    const bridge = yield* scopedBridge;
    const context = yield* Effect.context<never>();
    const run = Effect.runSyncWith(context);

    let active: boolean | undefined;
    let showFormatted = false;
    let navigationEnabled = false;
    let hover: HoverPreferences = hoverPreferences(citationSettings.defaults);
    const sections = new LiveSections();
    const hoverWorkspace = workspaceTrigger(workspace, run);
    const rerender = rerenderReadingViewsIn(workspace);

    const applySettings = Effect.fnUntraced(function* (
      next: Readonly<Settings>,
    ) {
      hover = hoverPreferences(next);
      const pandocCitations = next["citation.pandoc-citations"];
      const formatted = pandocCitations && next["citation.show-formatted"];
      const navigation = pandocCitations && next["citation.open-as-links"];
      const nextActive = formatted || navigation;
      if (
        nextActive === active &&
        formatted === showFormatted &&
        navigation === navigationEnabled
      ) {
        return;
      }
      const initial = active === undefined;
      const activeChanged = nextActive !== active;
      active = nextActive;
      showFormatted = formatted;
      navigationEnabled = navigation;
      if (activeChanged) {
        yield* Effect.logInfo(
          nextActive ? "Citekey reading enabled" : "Citekey reading disabled",
        );
      } else {
        yield* Effect.logDebug("Citekey reading treatment changed").pipe(
          Effect.annotateLogs({
            navigationEnabled: navigation,
            showFormatted: formatted,
          }),
        );
      }
      if (initial) return;
      yield* rerender;
    });

    const buildCitationElement = (
      doc: Document,
      sourcePath: string,
      {
        content,
        renderedNodes,
        states,
        works,
        at,
        lookup,
      }: {
        content: PresentedCitation | string;
        renderedNodes: readonly ChildNode[];
        states: readonly CitationKeyState[];
        works: CitationNavigation["works"];
        at: CitationNavigation["shown"];
        lookup: CitationLookupAnswer | null;
      },
    ): { element: HTMLElement; navigation: CitationNavigation } => {
      const themeClasses = [
        themeHook.citationKey,
        ...citationStateHooks(citationState(states)),
      ];
      const element = citationElement(doc, content, {
        themeClasses,
        links: {
          isUnresolved: (linkpath) =>
            run(metadata.firstLinkpathDest(linkpath, sourcePath)) === null,
        },
      });
      if (typeof content === "string")
        element.replaceChildren(...renderedNodes);
      const navigation: CitationNavigation = {
        works,
        shown: at,
        where: { surface: "reading" },
        open: (citekey, pane) => {
          bridge.runAndForget(citekeyEditor.openCitekey(citekey, pane));
        },
        showPopover: Option.map(
          citationPopover,
          ({ show }) =>
            (request) =>
              bridge.runAndForget(show(request)),
        ),
        hoverPreferences: () => hover,
        hoverNotePath: (citekey) =>
          run(citekeyEditor.hoverNotePath(citekey, lookup)),
        workspace: hoverWorkspace,
        hoverTarget: () => {
          const hoverParent = markdownViewOf(
            run(workspace.markdownViews),
            element,
          );
          return hoverParent === null
            ? null
            : { workspace: hoverWorkspace, hoverParent, sourcePath };
        },
      };
      if (navigationEnabled && states.includes("resolved")) {
        markCitationClick(element, "open");
        attachCitationNavigation(element, navigation);
        return { element, navigation };
      }
      markCitationClick(element, "none");
      if (!navigationEnabled && showFormatted) {
        attachClosedCitationGestures(element, navigation);
        return { element, navigation };
      }
      attachCitationHover(element, navigation);
      return { element, navigation };
    };

    const show = (
      el: HTMLElement,
      ctx: MarkdownPostProcessorContext,
      {
        citations,
        rebuilt,
        range,
        lookup,
        placed,
        text,
      }: HeldSection & {
        text: Pick<Held<DocumentCitations>, "value" | "status"> | null;
        range?: ReturnType<typeof sectionRange>;
      },
    ): void => {
      const answer = text?.value.lookup ?? lookup.current?.value ?? null;
      const resolutionPending = answer === null;
      if (text === null && !resolutionPending) return;
      const failure = text?.value.presentationFailure;
      const diagnostic = failure && noteProfileFailureText(failure);
      renderProfileRecovery(
        el,
        { workspace: hoverWorkspace },
        {
          path: failure && profileSwitchPath(failure),
        },
      );
      const snapshotState = (citekey: string) =>
        citekeyState(heldResolution(answer, citekey));
      const stateOf =
        text === null ? snapshotState : literalKeyStateOf(text.value);
      const coordinates = sectionCoordinates(
        citations,
        rebuilt ? null : (range ?? sectionRange(ctx, el)),
      );
      const counts = new Map<string, number>();
      const resolved = citations.map((citation, index) => {
        if (!rebuilt) return citation;
        const matches = readingKeys(citation.display, citation.footnote).map(
          (key) => {
            const ordinal = counts.get(key) ?? 0;
            counts.set(key, ordinal + 1);
            const choices = text?.value.reading?.get(key);
            return choices?.[ordinal] ?? choices?.[0];
          },
        );
        const match = matches[0] ?? matches[1];
        if (!match) return citation;
        const occurrence = text?.value.formatted.get(match.source)?.[
          match.ordinal
        ];
        if (occurrence)
          coordinates[index] = { kind: "offset", start: occurrence.start };
        return { ...citation, source: match.source };
      });
      const place = (
        citation: SectionCitation,
        index: number,
        renderedNodes: readonly ChildNode[],
      ): HTMLElement => {
        const content = showFormatted
          ? text === null
            ? null
            : citationContent(resolved[index]!, text.value, coordinates[index])
          : null;
        const previous = placed[index];
        const shown =
          content ??
          (text?.status === "fresh" ? citation.source : previous?.shown) ??
          citation.source;
        const nextDiagnostic =
          text === null ? previous?.diagnostic : diagnostic;
        const states = citationKeyStates(citation, stateOf);
        const works = text === null ? [] : citedWorks(citation, text.value);
        const at =
          content === null
            ? undefined
            : { citation: resolved[index]!, at: coordinates[index] };
        if (
          previous !== undefined &&
          shownEqual(previous.shown, shown) &&
          previous.states.length === states.length &&
          previous.states.every((state, i) => state === states[i])
        ) {
          if (nextDiagnostic !== previous.diagnostic) {
            setProfileDiagnostic(previous.element, nextDiagnostic);
            previous.diagnostic = nextDiagnostic;
          }
          Object.assign(previous.navigation, {
            works,
            shown: at,
            hoverNotePath: (citekey: string) =>
              run(citekeyEditor.hoverNotePath(citekey, answer)),
          });
          return previous.element;
        }
        const built = buildCitationElement(el.ownerDocument, ctx.sourcePath, {
          content: shown,
          renderedNodes,
          states,
          works,
          at,
          lookup: answer,
        });
        if (nextDiagnostic !== undefined)
          setProfileDiagnostic(built.element, nextDiagnostic);
        placed[index] = {
          ...built,
          renderedNodes,
          shown,
          states,
          diagnostic: nextDiagnostic,
        };
        return built.element;
      };
      if (placed.length === 0) {
        replaceCitations(citations, place);
        return;
      }
      for (const [index, citation] of citations.entries()) {
        const { element: previous, renderedNodes } = placed[index]!;
        const next = place(citation, index, renderedNodes);
        if (next !== previous) previous.replaceWith(next);
      }
    };

    const parser = yield* CitationParse;
    interface PendingElement {
      input: ElementInput;
      entry: ReturnType<typeof Promise.withResolvers<ElementCitation[]>>;
    }
    const pending = new Map<string, PendingElement>();
    const send = (batch: PendingElement[]) => {
      const finish = (groups: ElementCitation[][]) =>
        batch.forEach(({ entry }, i) => entry.resolve(groups[i] ?? []));
      void bridge
        .runPromise(parser.parseElements(batch.map(({ input }) => input)))
        .then(finish, () => finish([]));
    };
    const parseElement = (input: ElementInput) => {
      const text = JSON.stringify(input);
      const known = pending.get(text);
      if (known) return known.entry.promise;
      const request = Promise.withResolvers<ElementCitation[]>();
      pending.set(text, { input, entry: request });
      if (pending.size === 1)
        queueMicrotask(() => {
          const batch = [...pending.values()];
          pending.clear();
          const firstScreen = 24;
          send(batch.slice(0, firstScreen));
          if (batch.length > firstScreen) send(batch.slice(firstScreen));
        });
      return request.promise;
    };
    const process = (
      el: HTMLElement,
      ctx: MarkdownPostProcessorContext,
    ): void | Promise<void> => {
      if (isDraftMarkdown(el)) return;
      if (active !== true) return;
      if (!el.textContent?.includes("@")) return;
      const file = run(vault.getFileByPath(ctx.sourcePath));
      if (!file) return;

      let discarded = false;
      const child = new MarkdownRenderChild(el);
      child.onunload = () => {
        discarded = true;
      };
      ctx.addChild(child);
      const info = ctx.getSectionInfo(el);
      const current = run(citationText.peek(ctx.sourcePath));
      const record = current?.value.placement;
      const exact = record && record.text === info?.text ? record : undefined;
      const range =
        info &&
        !el.closest(".footnotes") &&
        !el.querySelector(":scope > .footnotes")
          ? (exact?.range(info.lineStart, info.lineEnd) ??
            sectionRange(ctx, el))
          : null;
      const source =
        info && range && range.to > range.from
          ? info.text.slice(range.from, range.to)
          : undefined;
      const place = (
        citations: readonly SectionCitation[],
        text: Held<DocumentCitations> | null,
        live?: LiveBlock,
      ) => {
        if (citations.length === 0) return;
        let rewrite: Effect.Effect<void> = Effect.void;
        const refresh = () => run(rewrite);
        const lookup = run(citationLookup.observe(refresh));
        const preview = live?.view.plugin(editorPreview);
        preview?.blocks.add(refresh);
        child.onunload = () => {
          preview?.blocks.delete(refresh);
          lookup[Symbol.dispose]();
        };
        const held: HeldSection = {
          citations,
          rebuilt: !live && source === undefined,
          lookup,
          placed: [],
        };
        const draw = (
          saved: Held<DocumentCitations> | null,
          at?: ReturnType<typeof sectionRange>,
        ) => {
          const value = preview?.current;
          show(el, ctx, {
            ...held,
            range: live?.range ?? at,
            text: value ? { value, status: "fresh" } : saved,
          });
        };
        rewrite = Effect.gen(function* () {
          if (active !== true) return;
          const saved = yield* citationText.peek(ctx.sourcePath);
          draw(saved);
        });
        lookup.set({
          citekeys: [
            ...new Set(
              citations.flatMap((citation) =>
                citation.keys.map(({ citekey }) => citekey),
              ),
            ),
          ],
        });
        sections.hold(el, ctx, rewrite);
        draw(text, range);
      };
      const direct =
        source && range && exact ? plainSection(el, range, exact) : undefined;
      if (direct) return place(direct, current);

      const parse = (
        target: ReturnType<typeof renderedSection>,
        live?: LiveBlock,
      ) =>
        parseElement(target.input).then((groups) => {
          if (discarded || !active) return;
          const visible = live
            ? liveCitations(target.input.markdown, groups).formatted
            : groups;
          place(
            target.place(visible),
            run(citationText.peek(ctx.sourcePath)),
            live,
          );
        });
      const read = () => {
        let missing = false;
        let visibleKey = false;
        let escapes = record?.escapes;
        if (source === undefined && (!record || current?.status !== "fresh")) {
          escapes = (part) => {
            if (part.includes("@")) visibleKey = true;
            if (
              !record ||
              (!missing &&
                /[!-/:-@[-`{-~]/.test(part) &&
                !record.decoded.includes(part))
            )
              missing = true;
            return record?.escapes?.(part);
          };
        }
        const section = renderedSection(el, source, escapes);
        if (!section.input.markdown.includes("@")) return;
        if (!missing || !visibleKey) return parse(section);
        return bridge
          .runPromise(citationText.read(ctx.sourcePath))
          .catch(() => null)
          .then((document) => {
            if (discarded || !active) return;
            const latest =
              document ?? run(citationText.peek(ctx.sourcePath))?.value;
            return parse(
              renderedSection(el, source, latest?.placement?.escapes),
            );
          });
      };
      if (info) return read();
      return Promise.resolve().then(() => {
        if (discarded || !active) return;
        const widget = el.closest<HTMLElement>(".cm-embed-block");
        const editor = widget?.closest<HTMLElement>(".cm-editor");
        const view = editor && EditorView.findFromDOM(editor);
        if (!widget || !view || el.closest(".internal-embed")) return read();
        const block = editorBlock(view, widget, el);
        if (!block) return;
        return parse(
          renderedSection(el, view.state.sliceDoc(block.from, block.to)),
          { view, range: block },
        );
      });
    };

    host.registerMarkdownPostProcessor((el, ctx) => process(el, ctx));
    yield* forkEach(settings.changes, applySettings);
    yield* forkEach(citationText.events, (event) =>
      event.type === "changed"
        ? sections.refresh(event.path)
        : event.type === "invalidated"
          ? sections.refresh()
          : undefined,
    );
    yield* retireReadingSurface(workspace, () => {
      active = false;
    });
  }).pipe(withLogCategory("citekey-reading")),
);
