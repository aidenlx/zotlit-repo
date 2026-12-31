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
import { ChromeProvider } from "./provider.tsx";

import { useChrome } from "#/core/chrome/model.ts";

export interface PanelRequest {
  /** The button that opens the panel. The panel stands at it, and the focus goes back to it. */
  readonly owner: HTMLElement;
  readonly part: string;
  readonly label: string;
  /** For the pop-over. With none, the host puts it at the edge of the owner. */
  readonly place?: PopoverPlace;
  readonly content: JSX.Element;
}

/** What a panel changes of its sheet on a phone. */
interface PanelSheet extends Partial<
  Pick<SheetRequest, "detents" | "opensAt">
> {
  /** Stands under the grabber in place of the name and Close, so it brings a Close of its own. */
  readonly head?: JSX.Element;
}

function PanelHead(props: {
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

const headId = (part: string) => `zpr-${part}-name`;

/** The surface stands outside the root of the reader, so it is a root of its own with the density of that one. */
function surfaceRoot({ owner, part }: PanelRequest): HTMLElement {
  const reader = owner.closest<HTMLElement>("[data-zpr-part='root']")!;
  const element = owner.ownerDocument.createElement("div");
  element.className = "zpr-root";
  element.dataset.zprInput = reader.dataset.zprInput;
  element.dataset.zprPart = part;
  return element;
}

/** Base UI finds the items of a group only in a document, so the first draw is in one. The host then takes the element. */
function draw(
  model: ChromeModel,
  into: HTMLElement,
  children: ComponentChildren,
): void {
  into.ownerDocument.body.append(into);
  render(<ChromeProvider model={model}>{children}</ChromeProvider>, into);
}

export function closePanel({ registry, shell, actions }: ChromeModel): void {
  const { panel } = registry.get(shell);
  actions.send({ type: panel === "list" ? "close-list" : "close-panel" });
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

/** The host hides the pop-over and gives the focus back before the content goes. */
export function openPopover(
  model: ChromeModel,
  request: PanelRequest,
): Disposable {
  const { owner, part, label, place, content } = request;
  const { ownerDocument } = owner;
  const body = surfaceRoot(request);
  body.setAttribute("role", "dialog");
  body.setAttribute("aria-labelledby", headId(part));
  draw(
    model,
    body,
    <div className="zpr:flex zpr:max-h-(--zpr-popover-room) zpr:w-80 zpr:max-w-full zpr:flex-col zpr:bg-pop">
      <PanelHead id={headId(part)} label={label} />
      <div className="zpr:min-h-0 zpr:overflow-y-auto">{content}</div>
    </div>,
  );
  const lifetime = new DisposableStack();
  lifetime.defer(() => render(null, body));
  const popover = model.host.popover({
    anchor: owner,
    ...(place && { place }),
    body,
    initialFocus: true,
    onCloseRequest: askShell(model),
    onHidden: () => lifetime.dispose(),
  });
  const moves = new ownerDocument.defaultView!.ResizeObserver(() =>
    popover.reposition(),
  );
  moves.observe(owner.closest("[data-zpr-part='root']")!);
  lifetime.defer(() => moves.disconnect());
  const onScroll = ({ target }: Event) => {
    if ((target as Node).contains(owner)) popover.reposition();
  };
  ownerDocument.addEventListener("scroll", onScroll, true);
  lifetime.defer(() =>
    ownerDocument.removeEventListener("scroll", onScroll, true),
  );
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

/** A sheet on a phone, and a pop-over elsewhere, also in a narrow pane. */
export function openPanel(
  model: ChromeModel,
  request: PanelRequest,
  sheet?: PanelSheet,
): Disposable {
  return model.host.platform.phone
    ? openSheet(model, request, sheet)
    : openPopover(model, request);
}
