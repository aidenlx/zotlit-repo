import type { BatchFailure } from "#obsidian/batch/batch-run.ts";
import { SecureRandom } from "effect/crypto";
import type { App } from "obsidian";
import { setIcon, setTooltip } from "obsidian";

import { renderProfileRecovery } from "@zotlit/obsidian-kit/profile-recovery.ts";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { BatchListControls, BatchProfileChoice } from "./types.ts";

import { describeSelectionSource } from "#obsidian/note-feature/selection-copy.ts";

export interface BatchRow {
  label: string;
  path?: string;
  profile?: string;
  reason?: string;
}

export function profileChoiceControl(
  parent: HTMLElement,
  choice: BatchProfileChoice,
  controls?: BatchListControls,
): void {
  const container = parent.createDiv({
    cls: cn(
      "zt:flex zt:flex-wrap zt:items-start zt:gap-x-4 zt:gap-y-2 zt:normal-case zt:tracking-normal zt:font-normal",
    ),
    attr: choice.scope ? { "data-profile-choice-scope": choice.scope } : {},
  });
  const text = profileChoiceText(choice);
  const description = container.createDiv({
    cls: cn("zt:min-w-0 zt:flex-1 zt:basis-56 zt:space-y-1"),
  });
  if (choice.scope) {
    description.createDiv({
      text: profileChoiceLabel(choice),
      cls: cn("zt:text-sm zt:font-medium zt:text-(--text-normal)"),
    });
  }
  const help = profileChoiceHelp(choice.scope);
  const helpEl = help
    ? description.createDiv({
        text: help,
        cls: cn(
          "zt:text-xs zt:leading-normal zt:text-pretty zt:text-(--text-muted)",
        ),
        attr: { id: `zt-profile-choice-${SecureRandom.uuidV4Unsafe()}` },
      })
    : undefined;
  const picker = container.createDiv({
    cls: cn(
      "zt:flex zt:min-w-0 zt:max-w-full zt:flex-col zt:items-start zt:gap-1",
    ),
  });
  if (controls) {
    const button = picker.createEl("button", {
      cls: cn("zt:max-w-full zt:gap-2"),
      attr: { type: "button", "data-profile-choice": "" },
    });
    button.createSpan({
      text: choice.scope
        ? (choice.label ?? m.modal_profile_choose_placeholder())
        : text,
      cls: cn("zt:truncate"),
    });
    setIcon(
      button.createSpan({
        cls: cn("zt:flex zt:shrink-0"),
        attr: { "aria-hidden": "true" },
      }),
      "chevron-down",
    );
    setTooltip(
      button,
      choice.scope && choice.label === undefined
        ? m.batch_profile_choose({ scope: profileChoiceLabel(choice) ?? "" })
        : text,
    );
    if (helpEl) button.setAttribute("aria-describedby", helpEl.id);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void controls.chooseProfile(choice);
    });
  } else {
    picker.createSpan({ text, cls: cn("zt:text-sm zt:break-words") });
  }
  if (!choice.scope) description.remove();
  const source =
    choice.label === undefined
      ? undefined
      : describeSelectionSource(choice.source);
  if (source)
    picker.createSpan({
      text: source,
      cls: cn("zt:text-xs zt:text-(--text-muted)"),
    });
}

function profileChoiceLabel({ count = 0, scope }: BatchProfileChoice) {
  switch (scope) {
    case "unresolved":
      return m.batch_profile_unresolved_label({ count });
    case "affected":
      return m.batch_profile_affected_label({ count });
    case "all-new":
      return m.batch_profile_override_all_label();
    case undefined:
      return undefined;
  }
}

function profileChoiceText({ label, count = 0, scope }: BatchProfileChoice) {
  switch (scope) {
    case "unresolved":
      return m.batch_profile_unresolved_destination({
        count,
        label: label ?? "",
      });
    case "affected":
      return label === undefined
        ? m.batch_profile_affected_choose({ count })
        : m.batch_profile_affected_destination({ count, label });
    case "all-new":
      return label === undefined
        ? m.batch_profile_override_all()
        : m.batch_profile_override_all_destination({ label });
    default:
      return m.batch_profile_destination({ label: label ?? "" });
  }
}

function profileChoiceHelp(
  scope: BatchProfileChoice["scope"],
): string | undefined {
  switch (scope) {
    case "unresolved":
      return m.batch_profile_unresolved_help();
    case "affected":
      return m.batch_profile_recovery_help();
    case "all-new":
      return m.batch_profile_override_all_help();
    default:
      return undefined;
  }
}

export type RowStatus = "pending" | "done" | "skipped" | "failed";

export const ROW_ICON: Record<RowStatus, string> = {
  pending: "circle-dashed",
  done: "check",
  skipped: "minus",
  failed: "x",
};

export const ROW_ICON_CLASS = lazyClasses((): Record<RowStatus, string> => ({
  pending: cn("zt:text-(--text-faint)"),
  done: cn("zt:text-(--text-success)"),
  skipped: cn("zt:text-(--text-muted)"),
  failed: cn("zt:text-(--text-error)"),
}));

export const ICON_CLS = lazyClasses(() => cn("zt:flex zt:shrink-0"));

export const GROUP_SUMMARY_CLS = lazyClasses(() =>
  cn(
    "zt:sticky zt:top-0 zt:z-10 zt:mb-1 zt:cursor-pointer zt:select-none zt:bg-(--modal-background) zt:py-1",
  ),
);

export const SECTION_SUMMARY_CLS = lazyClasses(() =>
  cn(
    GROUP_SUMMARY_CLS(),
    "zt:text-xs zt:font-semibold zt:uppercase zt:tracking-wide zt:text-(--text-muted)",
  ),
);

const SECTION_OPEN_MAX = 50;

const MOUNT_CHUNK = 200;

const ROW_CLS = lazyClasses(() =>
  cn(
    "zt:flex zt:items-center zt:gap-2 zt:py-0.5 zt:min-w-0 zt:[content-visibility:auto] zt:[contain-intrinsic-size:auto_1.5rem]",
  ),
);
const ROW_LABEL_CLS = lazyClasses(() =>
  cn("zt:truncate zt:text-sm zt:text-(--text-normal)"),
);

/** Mounts the first rows now, and each later chunk in a task of its own while the list is on the screen. */
export async function mountInChunks<T>(
  items: readonly T[],
  mount: (item: T) => void,
  isShown: () => boolean,
): Promise<void> {
  for (let start = 0; start < items.length; start += MOUNT_CHUNK) {
    if (start > 0) {
      await yieldToMain();
      if (!isShown()) return;
    }
    for (const item of items.slice(start, start + MOUNT_CHUNK)) mount(item);
  }
}

export interface RowGroupContent<T> {
  items: readonly T[];
  renderRow: (ul: HTMLElement, item: T) => void;
  open?: boolean;
}

export function rowGroup<T>(
  parent: HTMLElement,
  summaryCls: string,
  {
    items,
    renderRow,
    open = items.length <= SECTION_OPEN_MAX,
  }: RowGroupContent<T>,
): HTMLElement {
  const details = parent.createEl("details", {
    cls: cn("zt:mb-4 zt:last:mb-0"),
    attr: open ? { open: "" } : {},
  });
  const summary = details.createEl("summary", { cls: summaryCls });
  const ul = details.createEl("ul", { cls: cn("zt:m-0 zt:list-none zt:p-0") });
  const mount = () =>
    mountInChunks(
      items,
      (item) => renderRow(ul, item),
      () => ul.isConnected,
    );
  if (open) {
    void mount();
    return summary;
  }
  const onToggle = () => {
    if (!details.open) return;
    details.removeEventListener("toggle", onToggle);
    void mount();
  };
  details.addEventListener("toggle", onToggle);
  return summary;
}

export function section<T>(
  parent: HTMLElement,
  header: string,
  content: RowGroupContent<T>,
): HTMLElement {
  const summary = rowGroup(parent, SECTION_SUMMARY_CLS(), content);
  summary.setText(header);
  return summary;
}

export function row(
  ul: HTMLElement,
  label: string,
  opts?: { indent?: boolean } & Omit<BatchRow, "label">,
): HTMLElement {
  const li = ul.createEl("li", {
    cls: cn(ROW_CLS(), opts?.indent && "zt:pl-6"),
  });
  const icon = li.createSpan({ cls: ICON_CLS() });
  const detailed = opts?.profile || opts?.path || opts?.reason;
  const content = detailed
    ? li.createDiv({ cls: cn("zt:flex-1 zt:min-w-0") })
    : li;
  const title = detailed
    ? content.createDiv({
        cls: cn("zt:flex zt:items-center zt:gap-2 zt:min-w-0"),
      })
    : li;
  title.createSpan({
    text: label,
    cls: ROW_LABEL_CLS(),
    attr: { "aria-label": label },
  });
  if (opts?.profile)
    title.createSpan({
      text: opts.profile,
      cls: cn(
        "zt:shrink-0 zt:rounded-sm zt:bg-(--background-modifier-hover) zt:px-1 zt:text-xs zt:text-(--text-muted)",
      ),
      attr: { "data-profile-stamp": "" },
    });
  for (const text of [opts?.path, opts?.reason]) {
    if (text)
      content.createDiv({
        text,
        cls: cn("zt:text-xs zt:text-(--text-muted) zt:break-all"),
      });
  }
  return icon;
}

function setRowIcon(icon: HTMLElement, status: RowStatus): void {
  icon.className = `${ICON_CLS()} ${ROW_ICON_CLASS()[status]}`;
  icon.dataset["rowStatus"] = status;
  setIcon(icon, ROW_ICON[status]);
}

export class RowStatusBoard {
  readonly #status = new Map<number, RowStatus>();
  readonly #icons = new Map<number, HTMLElement>();

  mount(
    ul: HTMLElement,
    task: BatchRow & { id: number; indent?: boolean },
  ): void {
    const icon = row(ul, task.label, task);
    setRowIcon(icon, this.#status.get(task.id) ?? "pending");
    this.#icons.set(task.id, icon);
  }

  set(id: number, status: RowStatus): void {
    this.#status.set(id, status);
    const icon = this.#icons.get(id);
    if (icon) setRowIcon(icon, status);
  }

  unmount(): void {
    this.#icons.clear();
  }
}

export interface StaticGroup {
  header: string;
  items: readonly BatchRow[];
  icon: string;
  colorCls: string;
}

export function listGroup(parent: HTMLElement, group: StaticGroup): void {
  if (group.items.length === 0) return;
  section(parent, group.header, {
    items: group.items,
    renderRow: (ul, item) => {
      const icon = row(ul, item.label, item);
      icon.addClass(group.colorCls);
      setIcon(icon, group.icon);
    },
  });
}

export function profileListGroup(
  parent: HTMLElement,
  group: StaticGroup & { profileHeader: (args: { count: number }) => string },
): void {
  if (!group.items.some((item) => item.profile)) {
    listGroup(parent, group);
    return;
  }
  for (const [profile, items] of Map.groupBy(
    group.items,
    (item) => item.profile,
  )) {
    listGroup(parent, {
      ...group,
      items,
      header: profile
        ? m.batch_profile_group({
            group: group.profileHeader({ count: items.length }),
            profile,
          })
        : group.header,
    });
  }
}

export function failureRow(
  ul: HTMLElement,
  failure: BatchFailure,
  app: App,
): void {
  const li = ul.createEl("li", {
    cls: cn(
      "zt:py-0.5 zt:min-w-0 zt:[content-visibility:auto] zt:[contain-intrinsic-size:auto_2.5rem]",
    ),
  });
  const r = li.createDiv({
    cls: cn("zt:flex zt:items-center zt:gap-2 zt:min-w-0"),
  });
  setIcon(r.createSpan({ cls: cn(ICON_CLS(), "zt:text-(--text-error)") }), "x");
  r.createSpan({
    text: failure.label,
    cls: cn("zt:truncate zt:text-sm"),
    attr: { "aria-label": failure.label },
  });
  li.createDiv({
    text: failure.message,
    cls: cn("zt:text-xs zt:text-(--text-muted) zt:pl-6"),
  });
  if (failure.recovery) renderProfileRecovery(li, app, failure.recovery);
}
