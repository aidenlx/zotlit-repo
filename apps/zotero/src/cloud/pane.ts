import type { CredentialStore } from "#kit/credential-store.ts";
import type { LaunchError } from "#kit/launcher.ts";
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import type { ZoteroSync } from "#kit/zotero-sync.ts";
import type { FluentMessage, FluentMessageArgs } from "#lib/l10n.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import { Effect, FiberSet, Stream, SubscriptionRef } from "effect";

import { lineOrigins } from "@zotlit/cloud-contract/lines";

import type { CompanionCloud } from "./cloud-api.ts";
import { makeCloudFileSync } from "./cloud-file-sync.ts";
import type { Flow } from "./device-flow.ts";
import { paneView } from "./device-flow.ts";
import { addressText, lineAddress } from "./file-sync.ts";
import { copyPassword, fillPasswordField } from "./password-field.ts";
import type { StorageUsage } from "./storage-usage.ts";
import { usageView } from "./storage-usage.ts";
import type { ZoteroStorage } from "./zotero-storage.ts";

import { Clipboard } from "#kit/clipboard.ts";
import { Launcher } from "#kit/launcher.ts";
import { ZoteroNotifier } from "#kit/notifier.ts";
import { l10nArgs } from "#lib/l10n.ts";

type CloudServices =
  | Clipboard
  | CompanionCloud
  | CredentialStore
  | ZoteroStorage
  | ZoteroSync;

function setText<I extends FluentMessageId>(
  element: Element,
  id: I,
  ...[args]: FluentMessageArgs<I>
): void {
  element.setAttribute("data-l10n-id", id);
  if (args) element.setAttribute("data-l10n-args", l10nArgs(id, args));
  else element.removeAttribute("data-l10n-args");
}

function setMessage(element: Element, message: FluentMessage): void {
  element.setAttribute("data-l10n-id", message.id);
  if ("args" in message)
    element.setAttribute("data-l10n-args", JSON.stringify(message.args));
  else element.removeAttribute("data-l10n-args");
}

function paneElements(doc: Document) {
  const get = (id: string): HTMLElement => {
    const element = doc.getElementById(id);
    if (!element) throw new Error(`the ZotLit pane has no #${id}`);
    return element;
  };
  const input = (id: string) => get(id) as HTMLInputElement;
  return {
    group: get("zotlit-cloud"),
    failed: get("zotlit-cloud-failed"),
    error: get("zotlit-cloud-error"),
    pricing: get("zotlit-cloud-pricing"),
    account: get("zotlit-cloud-account"),
    checked: get("zotlit-cloud-account-checked"),
    idle: get("zotlit-cloud-idle"),
    use: get("zotlit-cloud-use"),
    status: get("zotlit-cloud-status"),
    code: get("zotlit-cloud-code"),
    userCode: input("zotlit-cloud-user-code"),
    open: get("zotlit-cloud-open"),
    cancel: get("zotlit-cloud-cancel"),
    inUse: get("zotlit-cloud-in-use"),
    url: input("zotlit-cloud-url"),
    urlNote: get("zotlit-cloud-url-note"),
    usage: get("zotlit-cloud-usage"),
    usageNote: get("zotlit-cloud-usage-note"),
    usageRoom: get("zotlit-cloud-usage-room"),
    makeSpace: get("zotlit-cloud-make-space"),
    files: get("zotlit-cloud-files"),
    plans: get("zotlit-cloud-usage-plans"),
    username: input("zotlit-cloud-username"),
    password: input("zotlit-cloud-password"),
    showPassword: get("zotlit-cloud-show-password"),
    copyUrl: get("zotlit-cloud-copy-url"),
    copyUsername: get("zotlit-cloud-copy-username"),
    copyPassword: get("zotlit-cloud-copy-password"),
    stop: get("zotlit-cloud-stop"),
  };
}

export const attachPane = Effect.fnUntraced(function* ({
  root,
  window,
}: PrefsPane) {
  const ui = paneElements(window.document);
  const clipboard = yield* Clipboard;
  const launcher = yield* Launcher;
  const notifier = yield* ZoteroNotifier;
  const fileSync = yield* makeCloudFileSync(window);
  const run = yield* FiberSet.makeRuntime<CloudServices>();
  const { accountOrigin, filesUrl, pricingUrl } = lineOrigins(fileSync.line);

  const showPassword = (
    password: ReturnType<typeof fileSync.madePassword>,
  ): void => {
    fillPasswordField(ui.password, password);
    ui.showPassword.hidden = password !== undefined;
  };

  const renderUsage = (usage: StorageUsage): void => {
    const { line, action, note } = usageView(usage);
    setMessage(ui.usage, line);
    ui.files.hidden = action !== "files";
    ui.plans.hidden = action !== "plans";
    ui.usageNote.hidden = note === undefined;
    if (!note) return;
    setMessage(ui.usageRoom, note.text);
    ui.makeSpace.hidden = !note.makeSpace;
    ui.usageNote.style.fontWeight = note.strong ? "600" : "";
  };

  const renderInUse = Effect.fnUntraced(function* (justMade: boolean) {
    const record = yield* fileSync.record;
    if (!record) return;
    const address = lineAddress(record.line);
    ui.url.value = addressText(address);
    setText(ui.urlNote, "zotlit-prefs-cloud-url-note", {
      scheme: `${address.scheme}://`,
    });
    ui.username.value = record.username;
    showPassword(justMade ? fileSync.madePassword() : undefined);
  });

  const render = Effect.fnUntraced(function* (flow: Flow) {
    const view = paneView(flow);
    ui.idle.hidden = !view.idle;
    ui.failed.hidden = view.failure === undefined;
    ui.code.hidden = view.userCode === undefined;
    ui.inUse.hidden = view.inUse === undefined;
    ui.status.hidden = view.status === undefined;
    if (view.status) setText(ui.status, view.status);
    if (view.failure) {
      setText(ui.error, view.failure.text);
      ui.pricing.hidden = !view.failure.pricing;
      ui.account.hidden = !view.failure.account;
      ui.checked.hidden = !view.failure.checkAccount;
    }
    if (view.userCode !== undefined) ui.userCode.value = view.userCode;
    if (view.inUse) yield* renderInUse(view.inUse.justMade);
    else {
      ui.url.value = "";
      ui.username.value = "";
      showPassword(undefined);
    }
    ui.group.hidden = false;
  });

  const redraw = Effect.flatMap(SubscriptionRef.get(fileSync.flow), (flow) =>
    render(flow),
  );

  const copy = (input: HTMLInputElement) =>
    Effect.suspend(() => clipboard.copy(input.value));

  const actions: [
    target: Element,
    type: "command" | "showing",
    name: string,
    action: Effect.Effect<unknown, LaunchError, CloudServices>,
  ][] = [
    [ui.use, "command", "use", fileSync.use],
    [ui.cancel, "command", "cancel", fileSync.cancel],
    [
      ui.open,
      "command",
      "open",
      Effect.flatMap(SubscriptionRef.get(fileSync.flow), (flow) =>
        flow._tag === "Code" ? launcher.open(flow.page) : Effect.void,
      ),
    ],
    [ui.pricing, "command", "pricing", launcher.open(pricingUrl)],
    [
      ui.account,
      "command",
      "account",
      launcher.open(`${accountOrigin}/account`),
    ],
    [ui.checked, "command", "account-checked", fileSync.accountChecked],
    [ui.stop, "command", "stop", fileSync.stop],
    [ui.files, "command", "files", launcher.open(filesUrl)],
    [ui.plans, "command", "plans", launcher.open(pricingUrl)],
    [
      ui.showPassword,
      "command",
      "show-password",
      Effect.map(fileSync.password, (password) => showPassword(password)),
    ],
    [ui.copyUrl, "command", "copy-url", copy(ui.url)],
    [ui.copyUsername, "command", "copy-username", copy(ui.username)],
    [
      ui.copyPassword,
      "command",
      "copy-password",
      Effect.flatMap(fileSync.password, (password) =>
        password ? copyPassword(password) : Effect.void,
      ),
    ],
    [root, "showing", "refresh", fileSync.refresh],
  ];
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      actions.map(([target, type, name, action]) => {
        const listener = () => {
          run(
            fileSync.act(
              name,
              Effect.tapDefect(action, () => redraw),
            ),
          );
        };
        target.addEventListener(type, listener);
        return () => target.removeEventListener(type, listener);
      }),
    ),
    (removals) =>
      Effect.sync(() => {
        for (const remove of removals) remove();
        ui.group.hidden = true;
      }),
  );
  yield* notifier.observe(["sync"], "zotlit-cloud-usage", (event) => {
    if (event === "finish") run(fileSync.readUsage);
  });
  yield* SubscriptionRef.changes(fileSync.usage).pipe(
    Stream.runForEach((usage) => Effect.sync(() => renderUsage(usage))),
    Effect.forkScoped,
  );
  yield* SubscriptionRef.changes(fileSync.flow).pipe(
    Stream.changes,
    Stream.runForEach((flow) => render(flow)),
    Effect.forkScoped,
  );
});
