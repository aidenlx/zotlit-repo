import { useAtomValue } from "@effect/atom-react";
import { Effect, Option } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { IconName } from "obsidian";
import { Component, Scope } from "obsidian";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { AnnotList } from "@zotlit/annotations/obsidian/annot-view/AnnotView.tsx";
import type { TargetOpenGesture } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import { viewTargetOpener } from "@zotlit/annotations/obsidian/attachment-open/view-opener.ts";
import { annotationsOfItems } from "@zotlit/item-query";
import { ColorDot } from "@zotlit/obsidian-kit/components/color-dot.tsx";
import { Disclosure } from "@zotlit/obsidian-kit/components/disclosure.tsx";
import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import {
  FirstLine,
  Icon,
} from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { PaneMessage } from "@zotlit/obsidian-kit/components/pane-state.tsx";
import { itemTypeIcon, PDF_ICON } from "@zotlit/obsidian-kit/item-type-icon.ts";
import { observeResize } from "@zotlit/obsidian-kit/observe-resize.ts";
import { useIsPhone } from "@zotlit/obsidian-kit/phone-store.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import { ViewRegistryProvider } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { answerOf } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";
import { annotationColorLabel } from "@zotlit/plugin-kernel/annotation-colors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  citedCount,
  listOf,
  settledIn,
  unreadPdfsIn,
} from "@zotlit/query-views/core/citing-papers/citing.ts";
import type { OnDeviceFiles } from "@zotlit/query-views/core/query-view/on-device.ts";
import { useOnDevice } from "@zotlit/query-views/core/query-view/on-device.ts";
import { serializeQueryFile } from "@zotlit/query-views/core/query-view/query-file.ts";
import { unreadPdfsNote } from "@zotlit/query-views/core/query-view/view-search.ts";
import type { AnnotationViewLink } from "@zotlit/query-views/obsidian/annot-view/annotation-view-link.ts";
import { CitingPapers } from "@zotlit/query-views/obsidian/citing-papers/list.tsx";
import { makeCitingReads } from "@zotlit/query-views/obsidian/citing-papers/reads.ts";
import type { CitingReads } from "@zotlit/query-views/obsidian/citing-papers/reads.ts";
import {
  CoverageText,
  useNoReading,
} from "@zotlit/query-views/obsidian/query-view/coverage-text.tsx";
import { QueryFileText } from "@zotlit/query-views/obsidian/query-view/query-file-text.ts";
import {
  LOADING_TEXT,
  ReaderLink,
  ZoteroNoteLink,
} from "@zotlit/query-views/obsidian/query-view/table-layout.tsx";
import { QueryView } from "@zotlit/query-views/obsidian/query-view/view.tsx";
import type {
  QueryViewDeps,
  QueryViewHost,
} from "@zotlit/query-views/obsidian/query-view/view.tsx";
import type { PaperMenuItem } from "@zotlit/query-views/obsidian/search-view/paper-menu.ts";
import { onSearchData } from "@zotlit/query-views/obsidian/search-view/search-data.ts";
import { useUniqueId } from "@zotlit/ui";

import type { CardItem, Values } from "./card-data.ts";
import type { CardField } from "./card-fields.ts";
import type { CardSession } from "./card-model.ts";
import {
  makeCardModel,
  patchCard,
  cardLibraries,
  CardModelProvider,
  useCardState,
} from "./card-model.ts";
import type { ReadingCardDisclosures } from "./document.ts";
import { READING_STATE_FACETS } from "./document.ts";
import type { ItemActions } from "./item-actions.ts";
import { FACET_LABELS } from "./library-tree.tsx";
import type { TreeModel } from "./tree-model.ts";

import { FILTER_CHIP_LINE_CLASS, TAG_CHIP_CLASS } from "#core/library/chip.ts";
import { TOUCH_TARGET_CLASS } from "#core/library/touch.ts";
import { waitForReads } from "#obsidian/library/model.ts";

function readingCardQueryText(key: string): string {
  return serializeQueryFile({
    filters: annotationsOfItems([key]),
    views: [
      {
        type: "annotations",
        name: m.library_view_card_annotations(),
        from: "annotations",
        problems: [],
        source: {},
      },
    ],
    problems: [],
    source: {},
  });
}

export interface ReadingCardDeps extends QueryViewDeps {
  registry: ViewRegistryHandle;
  run: ViewRun;
  items: ItemActions;
  onDevice: Option.Option<OnDeviceFiles>;
}

export interface ReadingCardHost {
  menu: (item: PaperMenuItem, button: HTMLElement) => void;
  openInSidebar: AnnotationViewLink["Service"]["showItem"];
  close: () => void;
  keepDisclosure: (name: keyof ReadingCardDisclosures, open: boolean) => void;
  selectTag: (name: string) => void;
  row: (key: string) => Values | null;
  stats: () => TreeModel["stats"];
  onEscape: NonNullable<QueryViewHost["layout"]>["onEscape"];
}

export class ReadingCard extends Component {
  readonly model;
  readonly registry;
  readonly query: QueryView;
  readonly citing: CitingReads;
  readonly #deps;
  readonly #host;
  readonly #scope: Scope;
  #release: (() => void) | null;
  #annotationsOf: string | null = null;
  #shownKey: string | null = null;

  constructor(deps: ReadingCardDeps, host: ReadingCardHost) {
    super();
    this.#deps = deps;
    this.#host = host;
    this.registry = deps.registry;
    this.model = makeCardModel(host.row);
    this.#release = this.registry.mount(this.model.session);
    this.citing = makeCitingReads(this.registry, deps);
    this.#scope = new Scope(deps.app.scope);
    this.query = new QueryView(deps, {
      scope: this.#scope,
      sourcePath: () => "",
      context: () => undefined,
      libraries: () => cardLibraries(this.state.key),
      text: new QueryFileText({ write: () => {} }),
      layout: { onEscape: host.onEscape },
    });
  }

  get state() {
    return this.registry.get(this.model.state);
  }
  #patch(patch: Partial<CardSession>): void {
    this.registry.update(this.model.session, patchCard(patch));
  }

  get whenSettled(): Effect.Effect<void> {
    return Effect.andThen(
      waitForReads(this.registry, this.model.loaded),
      Effect.promise(() => this.query.settled),
    );
  }
  get settled(): Promise<void> {
    return answerOf(this.#deps.run(this.whenSettled), undefined);
  }

  override onload(): void {
    this.#release ??= this.registry.mount(this.model.session);
    this.addChild(this.query);
    this.register(
      this.registry.subscribe(this.model.state, ({ key, disclosures }) => {
        if (key !== this.#shownKey) {
          this.#shownKey = key;
          this.query.clear();
          this.#annotationsOf = null;
        }
        if (key !== null && disclosures.annotations) this.#readAnnotations();
      }),
    );
    this.#countCitingPapers();
    this.register(() => {
      this.#release?.();
      this.#release = null;
    });
  }

  render(el: HTMLElement): void {
    this.query.layout.render(
      el,
      <ViewRegistryProvider registry={this.registry}>
        <CardModelProvider value={this.model}>
          <CardBody card={this} />
        </CardModelProvider>
      </ViewRegistryProvider>,
    );
    const keys = this.#deps.cardFocus.hold(el, this.#scope, this.query);
    this.register(() => keys[Symbol.dispose]());
  }

  show(key: string | null): void {
    this.#patch({ key });
  }

  showDisclosures(disclosures: ReadingCardDisclosures): void {
    this.#patch({ disclosures });
  }

  disclose(name: keyof ReadingCardDisclosures, open: boolean): void {
    const { disclosures } = this.state;
    this.#patch({ disclosures: { ...disclosures, [name]: open } });
    this.#host.keepDisclosure(name, open);
  }

  #readAnnotations(): void {
    const { key } = this.state;
    if (key === null || this.#annotationsOf === key) return;
    this.#annotationsOf = key;
    this.query.setText(readingCardQueryText(key));
  }

  #countCitingPapers(): void {
    const { citing, registry } = this;
    const { target } = this.model;
    const count = () => {
      const key = registry.get(target);
      if (key !== null) citing.count([key]);
    };
    this.register(
      registry.subscribe(target, () => {
        citing.clear();
        count();
      }),
    );
    this.register(onSearchData(registry, this.#deps.pdfTexts, count));
    this.register(() => citing[Symbol.dispose]());
  }

  get items(): ItemActions {
    return this.#deps.items;
  }

  get literatureNotes(): ReadingCardDeps["literatureNotes"] {
    return this.#deps.literatureNotes;
  }

  get onDevice(): OnDeviceFiles | undefined {
    return Option.getOrUndefined(this.#deps.onDevice);
  }

  get readers(): TargetOpenGesture {
    return viewTargetOpener(this.registry, this.#deps.opener);
  }

  get host(): ReadingCardHost {
    return this.#host;
  }
}

const FILE_ICONS: Readonly<Record<string, string>> = {
  pdf: PDF_ICON,
  epub: "book-open",
  web: "globe",
  image: "image",
};

const LABEL = lazyClasses(() =>
  cn("zt:m-0 zt:text-xs zt:font-(--font-medium) zt:text-muted-foreground"),
);

function Part({
  name,
  label,
  children,
}: {
  name: string;
  label: string;
  children: ReactNode;
}) {
  const id = useUniqueId();
  return (
    <section
      aria-labelledby={id}
      data-library-card-part={name}
      className="zt:flex zt:flex-col zt:gap-(--size-2-2)"
    >
      <div role="heading" aria-level={3} id={id} className={LABEL()}>
        {label}
      </div>
      {children}
    </section>
  );
}

function Fields({ fields, id }: { fields: readonly CardField[]; id?: string }) {
  return (
    <dl id={id} className="zt:m-0 zt:grid zt:grid-cols-1 zt:gap-y-(--size-4-2)">
      {fields.map((field) => (
        <div key={field.name} data-library-card-fact={field.name}>
          <dt className={LABEL()}>{field.label}</dt>
          <dd className="zt:m-0 zt:min-w-0 zt:text-(length:--font-ui-small) zt:break-words zt:whitespace-pre-line zt:select-text">
            {field.href ? (
              <a
                className="external-link"
                href={field.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {field.text}
              </a>
            ) : (
              field.text
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Abstract({ abstract }: { abstract: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  const id = useUniqueId();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      setLong(
        el.clientHeight === 0
          ? abstract.length > ABSTRACT_LINES_LENGTH
          : el.scrollHeight > el.clientHeight + 1,
      );
    };
    measure();
    const observing = observeResize(el, [el], measure);
    return () => observing[Symbol.dispose]();
  }, [abstract]);
  return (
    <Part name="abstract" label={m.library_view_card_abstract()}>
      <p
        id={id}
        ref={ref}
        className={cn(
          "zt:m-0 zt:text-(length:--font-ui-small) zt:leading-(--line-height-normal) zt:whitespace-pre-line zt:select-text",
          !open && "zt:line-clamp-4",
        )}
        data-library-card-abstract=""
      >
        {abstract}
      </p>
      {(long || open) && (
        <Disclosure
          variant="link"
          className="zt:self-start"
          open={open}
          onOpenChange={setOpen}
          aria-controls={id}
          data-library-card-toggle="abstract"
        >
          {open
            ? m.library_view_card_show_less()
            : m.library_view_card_show_more()}
        </Disclosure>
      )}
    </Part>
  );
}

const ABSTRACT_LINES_LENGTH = 180;

const CHIP = lazyClasses(() =>
  cn(
    "zt:inline-flex zt:max-w-full zt:min-w-0 zt:items-center zt:gap-1 zt:rounded-(--radius-l) zt:bg-(--background-modifier-hover) zt:px-(--size-4-2) zt:py-0.5 zt:text-xs zt:text-(--text-normal)",
  ),
);

const FOCUS_RING = lazyClasses(() =>
  cn("zt:outline-hidden zt:focus-visible:shadow-focus"),
);

function InfoLine({
  name,
  label,
  icon,
  chips = false,
  children,
}: {
  name: string;
  label: string;
  icon: IconName;
  chips?: boolean;
  children: ReactNode;
}) {
  const id = useUniqueId();
  return (
    <section
      aria-labelledby={id}
      data-library-card-part={name}
      className="zt:flex zt:min-w-0 zt:items-start zt:gap-(--size-4-2)"
    >
      <FirstLine
        className={
          chips ? FILTER_CHIP_LINE_CLASS() : "zt:text-(length:--font-ui-small)"
        }
      >
        <Icon
          name={icon}
          size="xs"
          className="zt:shrink-0 zt:text-muted-foreground"
        />
      </FirstLine>
      <div role="heading" aria-level={3} id={id} className="zt:sr-only">
        {label}
      </div>
      <div className="zt:min-w-0 zt:flex-1 zt:text-(length:--font-ui-small)">
        {children}
      </div>
    </section>
  );
}

function OpenPdfButton({
  files,
  itemKey,
  items,
}: {
  files: OnDeviceFiles | undefined;
  itemKey: string;
  items: ItemActions;
}) {
  const mark = useOnDevice(files, itemKey);
  const opening = mark?.kind === "opening" ? mark : null;
  const progress = opening?.progress ?? null;
  return (
    <>
      <Button
        variant="cta"
        icon={opening ? "arrow-down-to-line" : "file-text"}
        aria-busy={opening !== null || undefined}
        data-library-card-action="pdf"
        data-library-card-opening={opening ? "" : undefined}
        onClick={() => items.openPdf(itemKey, false)}
      >
        {opening
          ? m.library_view_card_opening_pdf()
          : m.library_view_menu_open_pdf()}
        {progress !== null && (
          <span className="zt:tabular-nums">{progress}</span>
        )}
      </Button>
      {opening && (
        <IconButton
          icon="x"
          className={TOUCH_TARGET_CLASS()}
          {...tooltipAttrs(m.library_view_card_stop_open())}
          data-library-card-action="stop-open"
          onClick={() => items.stopPdf(itemKey)}
        />
      )}
    </>
  );
}

function OnDeviceLine({
  files,
  itemKey,
}: {
  files: OnDeviceFiles | undefined;
  itemKey: string;
}) {
  const mark = useOnDevice(files, itemKey);
  if (mark === null) return null;
  return (
    <div
      className="zt:mt-(--size-2-3) zt:flex zt:items-start zt:gap-1.5 zt:text-xs zt:text-muted-foreground"
      data-library-card-device={mark.kind}
    >
      <FirstLine>
        <Icon name={mark.icon} size="xs" />
      </FirstLine>
      <div className="zt:min-w-0">
        <div className="zt:tabular-nums">{mark.label}</div>
        {mark.stopReason !== null && <div>{mark.stopReason}</div>}
      </div>
    </div>
  );
}

function CardTitle({
  id,
  title,
  clamp,
}: {
  id: string;
  title: string;
  clamp: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !clamp) return;
    const measure = () => {
      setLong(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    const observing = observeResize(el, [el], measure);
    return () => observing[Symbol.dispose]();
  }, [clamp]);
  const toggle = () => setOpen(!open);
  return (
    <div
      ref={ref}
      role="heading"
      aria-level={2}
      id={id}
      className={cn(
        "zt:m-0 zt:mt-(--size-2-3) zt:font-(family-name:--zt-font-display) zt:text-base zt:leading-title zt:font-(--font-semibold) zt:text-balance zt:break-words zt:text-(--text-normal) zt:select-text",
        clamp && !open && "zt:line-clamp-3",
      )}
      data-library-card-title=""
    >
      {long || open ? (
        <span
          role="button"
          tabIndex={0}
          aria-expanded={open}
          className={FOCUS_RING()}
          data-library-card-title-toggle=""
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            toggle();
          }}
        >
          {title}
        </span>
      ) : (
        title
      )}
    </div>
  );
}

function CardBody({ card }: { card: ReadingCard }) {
  const key = useCardState((s) => s.key);
  const notes = card.literatureNotes;
  const hasNote = useSyncExternalStore(
    (listener) => notes.on("changed", listener),
    () => key !== null && notes.find(key) !== null,
  );
  const item = useCardState((s) => s.item);
  const loading = useCardState((s) => s.loading);
  const disclosures = useCardState((s) => s.disclosures);
  const isPhone = useIsPhone();
  const titleId = useUniqueId();
  const fieldsId = useUniqueId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const abstractRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef<HTMLDivElement>(null);
  const bodyHeight = useRef(0);
  useLayoutEffect(() => {
    if (!loading && bodyRef.current)
      bodyHeight.current =
        bodyRef.current.offsetHeight + (abstractRef.current?.offsetHeight ?? 0);
    loadingRef.current?.style.setProperty(
      "--zt-card-body-height",
      `${bodyHeight.current}px`,
    );
  });
  const close = (
    <span className="zt:absolute zt:end-(--size-4-4) zt:top-(--size-4-4) zt:z-(--layer-cover) zt:flex zt:rounded-(--radius-s) zt:bg-(--zt-library-card-ground)">
      <IconButton
        icon="x"
        className={TOUCH_TARGET_CLASS()}
        data-library-card-close=""
        {...tooltipAttrs(m.library_view_card_close())}
        onClick={card.host.close}
      />
    </span>
  );
  if (key === null)
    return (
      <>
        {close}
        <NoPaper stats={card.host.stats()} />
      </>
    );
  const { items, host, readers } = card;
  const { openInSidebar } = host;
  const pinned = Platform.isMobile;
  const note = hasNote
    ? { icon: "notebook-pen" as const, label: m.library_view_menu_open_note() }
    : { icon: "file-plus" as const, label: m.library_view_menu_write_note() };
  const openNote = () => items.openNote(key, false);
  const isStandalone = item?.itemType === "attachment";
  const actions = (
    <>
      <div
        className={cn(
          "zt:flex zt:flex-wrap zt:items-center zt:gap-(--size-2-2)",
          !pinned && "zt:mt-(--size-4-4)",
        )}
      >
        {item?.pdf && (
          <OpenPdfButton files={card.onDevice} itemKey={key} items={items} />
        )}
        {isPhone && item?.pdf ? (
          <IconButton
            icon={note.icon}
            className={TOUCH_TARGET_CLASS()}
            {...tooltipAttrs(note.label)}
            data-library-card-action="note"
            onClick={openNote}
          />
        ) : (
          <Button
            {...(!item?.pdf && { variant: "cta" as const })}
            icon={note.icon}
            data-library-card-action="note"
            onClick={openNote}
          >
            {note.label}
          </Button>
        )}
        {isStandalone && item?.pdf && (
          <Button
            icon="file-pen-line"
            data-library-card-action="paper-details"
            onClick={() => items.completePaperDetails(key)}
          >
            {m.paper_details_modal_title()}
          </Button>
        )}
        <IconButton
          icon="more-horizontal"
          className={TOUCH_TARGET_CLASS()}
          {...tooltipAttrs(m.library_view_card_more())}
          data-library-card-action="more"
          onClick={(event: ReactMouseEvent<HTMLElement>) =>
            host.menu(
              {
                indexedKey: key,
                pdf: item?.pdf ?? false,
                isStandalone,
              },
              event.currentTarget,
            )
          }
        />
        {Option.isSome(openInSidebar) && (
          <IconButton
            icon="highlighter"
            className={TOUCH_TARGET_CLASS()}
            data-library-card-action="sidebar"
            {...tooltipAttrs(m.library_view_card_open_in_annot_view())}
            onClick={() => openInSidebar.value(key)}
          />
        )}
      </div>
      <OnDeviceLine files={card.onDevice} itemKey={key} />
    </>
  );

  const hasInfo =
    !!item &&
    (item.where.length > 0 ||
      item.tags.length > 0 ||
      item.files.length > 0 ||
      item.notes.length > 0 ||
      item.added !== null ||
      item.fields.length > 0);
  return (
    <>
      {close}
      <section
        className="zt:relative zt:flex zt:h-full zt:min-h-0 zt:flex-col zt:overflow-y-auto zt:[scrollbar-gutter:stable] zt:px-(--size-4-4) zt:pt-(--size-4-4) zt:pb-(--size-4-8) zt:@2xl/card:grid zt:@2xl/card:grid-cols-2 zt:@2xl/card:content-start zt:@2xl/card:items-start zt:@2xl/card:gap-x-(--size-4-8)"
        aria-labelledby={titleId}
        data-library-card-columns=""
      >
        <div className="zt:flex zt:min-w-0 zt:flex-col">
          <div className="zt:flex zt:min-h-(--icon-size) zt:items-center zt:gap-(--size-2-2) zt:pe-(--size-4-8) zt:group-data-mobile/root:min-h-(--touch-size-m) zt:group-data-mobile/root:pe-(--touch-size-m)">
            {item?.type && (
              <div
                className="zt:flex zt:min-w-0 zt:flex-1 zt:items-center zt:gap-1.5 zt:text-xs zt:font-(--font-medium) zt:tracking-label zt:text-muted-foreground zt:uppercase"
                data-library-card-part="type"
              >
                <Icon
                  name={itemTypeIcon(item.itemType)}
                  size="xs"
                  className="zt:shrink-0"
                  data-library-card-type-icon={itemTypeIcon(item.itemType)}
                />
                <span className="zt:truncate">{item.type}</span>
              </div>
            )}
          </div>
          <CardTitle
            key={item?.title}
            id={titleId}
            title={item?.title ?? ""}
            clamp={pinned}
          />
          {item?.creators && (
            <div
              className="zt:mt-(--size-2-3) zt:text-(length:--font-ui-small) zt:break-words zt:text-(--text-normal) zt:select-text"
              data-library-card-creators=""
            >
              {item.creators}
            </div>
          )}
          {item?.venue && (
            <div
              className="zt:mt-(--size-2-1) zt:text-(length:--font-ui-small) zt:break-words zt:text-muted-foreground zt:italic zt:select-text"
              data-library-card-venue=""
            >
              {item.venue}
            </div>
          )}
          {item && (item.doi || item.citationKey) && (
            <div
              className="zt:mt-(--size-4-3) zt:flex zt:flex-wrap zt:items-center zt:gap-(--size-2-3)"
              data-library-card-part="ids"
            >
              {item.doi && (
                <a
                  className={cn(
                    CHIP(),
                    FOCUS_RING(),
                    "zt:no-underline zt:hover:bg-(--background-modifier-active-hover)",
                  )}
                  href={item.doi.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-library-card-doi=""
                >
                  <Icon
                    name="link"
                    size="xs"
                    className="zt:shrink-0 zt:text-muted-foreground"
                  />
                  <span className="zt:truncate">{`doi:${item.doi.text}`}</span>
                </a>
              )}
              {item.citationKey && (
                <span
                  className={cn(CHIP(), "zt:pe-0.5")}
                  data-library-card-citekey=""
                >
                  <Icon
                    name="at-sign"
                    size="xs"
                    className="zt:shrink-0 zt:text-muted-foreground"
                  />
                  <span className="zt:truncate zt:select-text">
                    {item.citationKey}
                  </span>
                  <CopyCitationKey onCopy={() => items.copyCitationKey(key)} />
                </span>
              )}
            </div>
          )}
          {!pinned && actions}
          {!loading && item?.abstract && (
            <div
              ref={abstractRef}
              className="zt:mt-(--size-4-4) zt:border-t-(length:--border-width) zt:border-(--background-modifier-border) zt:pt-(--size-4-4)"
            >
              <Abstract key={item.abstract} abstract={item.abstract} />
            </div>
          )}
        </div>
        {loading ? (
          <div
            ref={loadingRef}
            data-library-card-loading=""
            className="zt:mt-(--size-4-4) zt:min-h-(--zt-card-body-height) zt:border-t-(length:--border-width) zt:border-(--background-modifier-border) zt:pt-(--size-4-4) zt:text-(length:--font-ui-small) zt:text-muted-foreground zt:@2xl/card:mt-0 zt:@2xl/card:border-t-0 zt:@2xl/card:pt-(--size-4-8)"
          >
            <span className={LOADING_TEXT()}>
              {m.query_view_table_loading()}
            </span>
          </div>
        ) : (
          <div
            ref={bodyRef}
            className="zt:mt-(--size-4-4) zt:flex zt:min-w-0 zt:flex-col zt:divide-y-(length:--border-width) zt:divide-(--background-modifier-border) zt:border-t-(length:--border-width) zt:border-(--background-modifier-border) zt:empty:hidden zt:@2xl/card:mt-0 zt:@2xl/card:border-t-0 zt:@2xl/card:pt-(--size-4-4) zt:[&>*]:py-(--size-4-4) zt:[&>*:last-child]:pb-0"
          >
            {item && hasInfo && (
              <div className="zt:flex zt:flex-col zt:gap-(--size-4-3)">
                {item.where.length > 0 && (
                  <InfoLine
                    name="where"
                    label={m.library_view_card_where()}
                    icon={
                      item.where.some((path) => path.length > 1)
                        ? "folder"
                        : "library"
                    }
                  >
                    <ul className="zt:m-0 zt:flex zt:list-none zt:flex-col zt:gap-(--size-2-1) zt:p-0">
                      {item.where.map((path) => (
                        <li
                          key={path.join("\u0000")}
                          className="zt:break-words"
                          data-library-card-path=""
                        >
                          {path.map((name, index) => (
                            <Fragment key={index}>
                              {index > 0 && (
                                <span
                                  aria-hidden="true"
                                  className="zt:text-muted-foreground"
                                >
                                  {" › "}
                                </span>
                              )}
                              {name}
                            </Fragment>
                          ))}
                        </li>
                      ))}
                    </ul>
                  </InfoLine>
                )}
                {item.tags.length > 0 && (
                  <InfoLine
                    name="tags"
                    label={m.library_view_card_tags()}
                    icon="tag"
                    chips
                  >
                    <ul className="zt:m-0 zt:flex zt:list-none zt:flex-wrap zt:gap-(--size-2-2) zt:p-0">
                      {item.tags.map((tag) => (
                        <li key={tag} className="zt:flex zt:max-w-full">
                          <span
                            role="button"
                            tabIndex={0}
                            data-library-card-tag={tag}
                            className={TAG_CHIP_CLASS()}
                            {...tooltipAttrs(
                              m.library_view_card_tag_filter({ tag }),
                            )}
                            onClick={() => host.selectTag(tag)}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter" && event.key !== " ")
                                return;
                              event.preventDefault();
                              host.selectTag(tag);
                            }}
                          >
                            {tag}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </InfoLine>
                )}
                {item.files.length > 0 && (
                  <InfoLine
                    name="files"
                    label={m.library_view_card_files()}
                    icon="paperclip"
                  >
                    <ul className="zt:m-0 zt:flex zt:list-none zt:flex-col zt:gap-(--size-2-1) zt:p-0">
                      {item.files.map((file) => (
                        <li key={file.key} className="zt:min-w-0">
                          <ReaderLink
                            readers={readers}
                            target={{
                              kind: "attachment",
                              attachmentKey: file.key,
                            }}
                          >
                            <Icon
                              name={FILE_ICONS[file.fileType] ?? "file"}
                              size="xs"
                              className="zt:shrink-0"
                            />
                            <span className="zt:truncate">{file.title}</span>
                          </ReaderLink>
                        </li>
                      ))}
                    </ul>
                  </InfoLine>
                )}
                {item.notes.length > 0 && (
                  <InfoLine
                    name="notes"
                    label={m.library_view_card_notes()}
                    icon="sticky-note"
                  >
                    <ul className="zt:m-0 zt:flex zt:list-none zt:flex-col zt:gap-(--size-2-1) zt:p-0">
                      {item.notes.map((note) => (
                        <li key={note.key} className="zt:flex zt:min-w-0">
                          <ZoteroNoteLink noteKey={note.key}>
                            {note.title}
                          </ZoteroNoteLink>
                        </li>
                      ))}
                    </ul>
                  </InfoLine>
                )}
                {(item.added !== null || item.fields.length > 0) && (
                  <div
                    data-library-card-part="footer"
                    className="zt:flex zt:flex-col zt:gap-(--size-4-2)"
                  >
                    <div className="zt:flex zt:flex-wrap zt:items-center zt:justify-between zt:gap-(--size-2-2) zt:text-xs zt:text-muted-foreground">
                      {item.added !== null && (
                        <span data-library-card-added="">
                          {m.library_view_card_added({ date: item.added })}
                        </span>
                      )}
                      {item.fields.length > 0 && (
                        <Disclosure
                          variant="link"
                          open={disclosures.allFields}
                          onOpenChange={(next) =>
                            card.disclose("allFields", next)
                          }
                          aria-controls={fieldsId}
                          data-library-card-toggle="fields"
                        >
                          {m.library_view_card_all_fields()}
                        </Disclosure>
                      )}
                    </div>
                    {item.fields.length > 0 &&
                      (disclosures.allFields ? (
                        <div data-library-card-part="fields">
                          <Fields fields={item.fields} id={fieldsId} />
                        </div>
                      ) : (
                        <div id={fieldsId} hidden />
                      ))}
                  </div>
                )}
                <CitedBy card={card} itemKey={key} />
              </div>
            )}
            {item && item.annotations > 0 && (
              <Annotations
                card={card}
                item={item}
                open={disclosures.annotations}
              />
            )}
          </div>
        )}
      </section>
      {pinned && (
        <div
          className="zt:shrink-0 zt:border-t-(length:--border-width) zt:border-(--background-modifier-border) zt:bg-(--zt-library-card-ground) zt:px-(--size-4-4) zt:py-(--size-4-2)"
          data-library-card-footer=""
        >
          {actions}
        </div>
      )}
    </>
  );
}

function NoPaper({ stats: atom }: { stats: TreeModel["stats"] }) {
  const result = useAtomValue(atom);
  const stats = Option.getOrNull(AsyncResult.value(result));
  const shown = stats
    ? READING_STATE_FACETS.filter((name) => stats[name] > 0)
    : [];
  return (
    <PaneMessage
      size="compact"
      className="zt:h-full zt:justify-center"
      data-library-card-empty=""
      title={m.library_view_card_empty()}
    >
      {shown.length > 0 && (
        <p
          className="zt:m-0 zt:text-xs zt:text-(--text-faint) zt:tabular-nums"
          data-library-card-stats=""
        >
          {shown.map((name, index) => (
            <Fragment key={name}>
              {index > 0 && <span aria-hidden="true">{" · "}</span>}
              <span data-library-card-stat={name}>
                {`${FACET_LABELS[name]()} ${m.library_view_tree_count({ count: stats![name] })}`}
              </span>
            </Fragment>
          ))}
        </p>
      )}
    </PaneMessage>
  );
}

const CITING_LIST = lazyClasses(() =>
  cn(
    "zt:-mx-(--zt-sv-row) zt:mt-(--size-2-2) zt:text-(length:--font-ui-small) zt:[--zt-sv-bar:0px] zt:[--zt-sv-label-gap:var(--size-4-2)] zt:[--zt-sv-row:var(--size-4-2)] zt:[--zt-sv-step:0px]",
  ),
);

function CitedBy({ card, itemKey }: { card: ReadingCard; itemKey: string }) {
  const { citing, readers } = card;
  const state = useAtomValue(citing.state);
  const headingId = useUniqueId();
  const listId = useUniqueId();
  const countRef = useRef<HTMLButtonElement>(null);
  const count = citedCount(state, itemKey);
  const noReading = useNoReading(card.query.pdfReading);
  if (count === 0) return null;
  const list = listOf(state, itemKey);
  const unread = unreadPdfsNote("counts", unreadPdfsIn(state), noReading);
  return (
    <section aria-labelledby={headingId} data-library-card-part="cited-by">
      <div
        role="heading"
        aria-level={3}
        id={headingId}
        className="zt:flex zt:tabular-nums"
      >
        <Disclosure
          ref={countRef}
          variant="link"
          open={list !== null}
          onOpenChange={() => citing.toggle(itemKey)}
          aria-controls={list === null ? undefined : listId}
          data-library-card-toggle="cited-by"
        >
          {m.search_view_cited_by({ count })}
        </Disclosure>
      </div>
      {unread !== null && (
        <p
          className="zt:mx-0 zt:mt-(--size-2-1) zt:mb-0 zt:text-xs zt:text-muted-foreground"
          data-library-card-unread-pdfs=""
        >
          <CoverageText
            note={unread}
            openSetting={card.query.pdfReading.openSetting}
          />
        </p>
      )}
      {list !== null && (
        <div className={CITING_LIST()}>
          <CitingPapers
            id={listId}
            readers={readers}
            list={list}
            settled={settledIn(state)}
            onRetry={() => {
              countRef.current?.focus();
              citing.retry(itemKey);
            }}
          />
        </div>
      )}
    </section>
  );
}

function Annotations({
  card,
  item,
  open,
}: {
  card: ReadingCard;
  item: CardItem;
  open: boolean;
}) {
  const failed = useSyncExternalStore(
    card.query.state.subscribe,
    () => card.query.state.getState().phase === "failed",
  );
  const headingId = useUniqueId();
  const coloursId = useUniqueId();
  const cardsId = useUniqueId();
  return (
    <section
      aria-labelledby={headingId}
      data-library-card-part="annotations"
      className="zt:flex zt:flex-col zt:gap-(--size-4-3)"
    >
      <div className="zt:flex zt:flex-wrap zt:items-center zt:justify-between zt:gap-(--size-2-2)">
        <div role="heading" aria-level={3} id={headingId} className={LABEL()}>
          {m.library_view_card_your_annotations()}
        </div>
        {item.colours.length > 0 && (
          <>
            <span id={coloursId} className="zt:sr-only">
              {m.library_view_card_colours()}
            </span>
            <ul
              aria-labelledby={coloursId}
              className="zt:m-0 zt:flex zt:list-none zt:flex-wrap zt:items-center zt:gap-(--size-4-2) zt:p-0 zt:text-xs zt:text-muted-foreground zt:tabular-nums"
              data-library-card-colours=""
            >
              {item.colours.map(({ color, count }) => (
                <li
                  key={color}
                  className="zt:flex zt:items-center zt:gap-1"
                  data-library-card-colour={color}
                  style={{ "--zt-annot-color": color } as CSSProperties}
                >
                  <ColorDot variant="swatch" aria-hidden="true" />
                  <span className="zt:sr-only">{`${annotationColorLabel(color)}: `}</span>
                  {count}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {!open && item.quotes.length > 0 && (
        <ul className="zt:m-0 zt:flex zt:list-none zt:flex-col zt:gap-(--size-4-2) zt:p-0">
          {item.quotes.map((quote) => (
            <li
              key={quote.key}
              data-library-card-quote={quote.kind}
              style={
                {
                  "--zt-annot-color":
                    quote.color || "var(--background-modifier-border)",
                } as CSSProperties
              }
              className="zt:border-s-3 zt:border-(--zt-annot-color) zt:ps-(--size-4-2) zt:text-(length:--font-ui-small)"
            >
              {quote.kind === "image" ? (
                <p className="zt:m-0 zt:text-muted-foreground">
                  {[
                    quote.text,
                    quote.page === ""
                      ? ""
                      : m.annot_view_page({ page: quote.page }),
                  ]
                    .filter((part) => part !== "")
                    .join(" · ")}
                </p>
              ) : (
                <>
                  <p className="zt:m-0 zt:line-clamp-3 zt:leading-(--line-height-normal) zt:break-words zt:whitespace-pre-line zt:select-text">
                    {quote.kind === "quote" ? `“${quote.text}”` : quote.text}
                  </p>
                  {(quote.page !== "" || quote.kind === "note") && (
                    <div
                      className="zt:mt-0.5 zt:text-xs zt:text-muted-foreground"
                      data-library-card-quote-page=""
                    >
                      {[
                        quote.page === ""
                          ? ""
                          : m.annot_view_page({ page: quote.page }),
                        quote.kind === "note"
                          ? m.library_view_card_annotation_note()
                          : "",
                      ]
                        .filter((part) => part !== "")
                        .join(" · ")}
                    </div>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <Disclosure
        variant="link"
        className="zt:self-start"
        open={open}
        onOpenChange={() => card.disclose("annotations", !open)}
        aria-controls={cardsId}
        data-library-card-toggle="annotations"
      >
        {open
          ? m.library_view_card_hide_annotations()
          : m.library_view_card_see_all({ count: item.annotations })}
      </Disclosure>
      <div id={cardsId} hidden={!open} className="zt:-mx-(--size-2-2)">
        {open &&
          (failed ? (
            <div
              role="alert"
              className="zt:px-(--size-2-2) zt:text-(length:--font-ui-small) zt:text-(--text-error)"
              data-library-card-failed=""
            >
              {m.library_view_card_failed()}
            </div>
          ) : (
            <div data-library-card-annotations="">
              <AnnotList collapsed />
            </div>
          ))}
      </div>
    </section>
  );
}

function CopyCitationKey({ onCopy }: { onCopy: () => void }) {
  return (
    <IconButton
      icon="copy"
      size="xs"
      className="zt:shrink-0 zt:p-(--size-2-1)"
      data-library-card-copy=""
      {...tooltipAttrs(m.library_view_card_copy_citation_key())}
      onClick={onCopy}
    />
  );
}
