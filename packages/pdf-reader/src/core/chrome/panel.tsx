/** @jsxImportSource preact */
import type { ChromeModel } from "#/core/chrome/model.ts";
import type {
  PopoverCloseReason,
  PopoverPlace,
  SheetCloseReason,
  SheetRequest,
} from "#/core/host.ts";
import type { ComponentChildren, JSX } from "preact";
import { render } from "preact";

import { IconButton } from "./native/icon-button.tsx";
import { GAP, withinPane } from "./panel-place.ts";
import { ChromeProvider } from "./provider.tsx";
import { watchMove } from "./watch-move.ts";

import { useChrome } from "#/core/chrome/model.ts";

export interface PanelRequest {
  readonly owner: HTMLElement;
  readonly part: string;
  readonly label: string;
  readonly place?: PopoverPlace;
  /** After each other close, the focus goes back to the owner. */
  readonly focusPaperAfter?: PopoverCloseReason;
  readonly holds?: (element: Element) => boolean;
  readonly content: JSX.Element;
}

interface PanelSheet extends Partial<
  Pick<SheetRequest, "detents" | "opensAt">
> {
  /** Stands under the grabber in place of the name and Close, so it brings a Close of its own. */
  readonly head?: JSX.Element;
}

export function PanelHead(props: {
  readonly id: string;
  readonly label: string;
}): JSX.Element {
  const model = useChrome();
  return (
    <div className="zpr:flex zpr:items-center zpr:justify-between zpr:ps-4 zpr:pe-2 zpr:pt-2">
      <span
        id={props.id}
        className="zpr:text-sm zpr:font-semibold zpr:text-foreground"
      >
        {props.label}
      </span>
      <IconButton
        icon="lucide-x"
        part="panel-close"
        label={model.host.t("pdf_reader_close")}
        onClick={() => closePanel(model)}
      />
    </div>
  );
}

export const headId = (part: string) => `zpr-${part}-name`;

function surfaceRoot({ owner, part }: PanelRequest): HTMLElement {
  const reader = owner.closest<HTMLElement>("[data-zpr-part='root']")!;
  const element = owner.ownerDocument.createElement("div");
  element.className = "zpr-root";
  element.dataset.zprInput = reader.dataset.zprInput;
  element.dataset.zprPart = part;
  return element;
}

/** Base UI lists the items of a group only while they stand in a document. */
function draw(
  model: ChromeModel,
  into: HTMLElement,
  children: ComponentChildren,
): void {
  into.ownerDocument.body.append(into);
  render(<ChromeProvider model={model}>{children}</ChromeProvider>, into);
}

export function closePanel({ registry, shell, actions }: ChromeModel): void {
  const { panel, tool } = registry.get(shell);
  if (tool === "panel") actions.send({ type: "press-tool-again" });
  else actions.send({ type: panel === "list" ? "close-list" : "close-panel" });
}

/** For `onCloseRequest` of a surface. The shell machine decides, and the owner of the surface hides it when the state says so. */
export const askShell =
  (model: ChromeModel) =>
  (reason: PopoverCloseReason | SheetCloseReason): true => {
    if (reason === "escape" || reason === "back")
      model.actions.send({ type: "escape" });
    else closePanel(model);
    return true;
  };

export function openPopover(
  model: ChromeModel,
  request: PanelRequest,
): Disposable {
  const { owner, part, label, place, focusPaperAfter, holds, content } =
    request;
  const { ownerDocument } = owner;
  const pane = owner.closest<HTMLElement>("[data-zpr-part='root']")!;
  const body = surfaceRoot(request);
  const keepInPane = () => {
    const width = pane.getBoundingClientRect().width - 2 * GAP;
    body.style.setProperty("--zpr-panel-width", `${width}px`);
  };
  keepInPane();
  body.setAttribute("role", "dialog");
  body.setAttribute("aria-labelledby", headId(part));
  draw(
    model,
    body,
    <div className="zpr:flex zpr:max-h-(--zpr-popover-room) zpr:w-80 zpr:max-w-(--zpr-panel-width) zpr:flex-col zpr:bg-pop">
      <PanelHead id={headId(part)} label={label} />
      <div className="zpr:min-h-0 zpr:overflow-y-auto">{content}</div>
    </div>,
  );
  const lifetime = new DisposableStack();
  lifetime.defer(() => render(null, body));
  const popover = model.host.popover({
    anchor: owner,
    ...(place && {
      place: withinPane(place, () => pane.getBoundingClientRect()),
    }),
    body,
    initialFocus: true,
    holds,
    onCloseRequest: (reason) => {
      if (reason === focusPaperAfter) model.actions.focusPaper();
      return askShell(model)(reason);
    },
    onHidden: () => lifetime.dispose(),
  });
  let stood = pane.getBoundingClientRect();
  const watch = lifetime.use(
    watchMove(owner, () => {
      const { left, top } = pane.getBoundingClientRect();
      if (Math.hypot(left - stood.left, top - stood.top) >= 1) {
        closePanel(model);
        return;
      }
      popover.reposition();
      watch.watchFromHere();
    }),
  );
  const sizes = new ownerDocument.defaultView!.ResizeObserver(() => {
    stood = pane.getBoundingClientRect();
    keepInPane();
    popover.reposition();
    watch.watchFromHere();
  });
  sizes.observe(pane);
  lifetime.defer(() => sizes.disconnect());
  return { [Symbol.dispose]: () => popover.hide() };
}

function openSheet(
  model: ChromeModel,
  request: PanelRequest,
  {
    head,
    detents = ["closed", "half", "full"],
    opensAt = "half",
  }: PanelSheet = {},
): Disposable {
  const { owner, part, label, content } = request;
  const header = surfaceRoot({ ...request, part: `${part}-head` });
  const body = surfaceRoot(request);
  draw(model, header, head ?? <PanelHead id={headId(part)} label={label} />);
  draw(model, body, content);
  const sheet = model.host.sheet({
    owner,
    header,
    body,
    label,
    detents,
    opensAt,
    onCloseRequest: askShell(model),
    onHidden: () => {
      render(null, header);
      render(null, body);
    },
  });
  return { [Symbol.dispose]: () => sheet.hide() };
}

export function openPanel(
  model: ChromeModel,
  request: PanelRequest,
  sheet?: PanelSheet,
): Disposable {
  return model.host.platform.phone
    ? openSheet(model, request, sheet)
    : openPopover(model, request);
}
