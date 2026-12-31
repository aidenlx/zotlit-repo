export interface SourceStatusAction {
  readonly label: string;
  readonly press: () => void;
}

export interface SourceStatusCard {
  readonly element: HTMLElement;
  readonly text: HTMLElement;
  readonly detail: HTMLElement;
}

export function drawSourceStatus(
  parent: HTMLElement,
  card: {
    readonly role: "alert" | "status";
    readonly reason: string | null;
    readonly stop: SourceStatusAction | null;
    readonly retry: SourceStatusAction | null;
  },
): SourceStatusCard {
  const { ownerDocument } = parent;
  const element = ownerDocument.createElement("div");
  element.className =
    "zpr-root zpr:pointer-events-none zpr:absolute zpr:inset-0 zpr:z-20 zpr:flex zpr:items-center zpr:justify-center zpr:p-4";
  element.role = card.role;
  element.dataset.zprPart = "source-status";
  if (card.reason) element.dataset.reason = card.reason;

  const box = ownerDocument.createElement("div");
  box.className =
    "zpr:pointer-events-auto zpr:flex zpr:flex-col zpr:items-center zpr:gap-2 zpr:rounded-md zpr:bg-pop zpr:p-4 zpr:text-center zpr:text-sm zpr:text-foreground zpr:shadow-md";
  const text = ownerDocument.createElement("p");
  const detail = ownerDocument.createElement("p");
  detail.className = "zpr:text-xs zpr:text-muted zpr:tabular-nums";
  detail.dataset.zprPart = "source-received";
  box.append(text, detail);
  for (const action of [card.stop, card.retry]) {
    if (!action) continue;
    const button = ownerDocument.createElement("button");
    button.textContent = action.label;
    button.addEventListener("click", action.press);
    box.append(button);
  }

  element.append(box);
  parent.append(element);
  return { element, text, detail };
}
