import type { FluentMessage, FluentMessageArgs } from "#lib/l10n.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import { getLogger } from "@logtape/logtape";
import type { Fiber, Redacted } from "effect";
import { Cause, Effect, Exit } from "effect";
import type { HttpClient } from "effect/http";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

import { credentialName } from "./cloud-api.ts";
import type { Flow, FlowEvent } from "./device-flow.ts";
import {
  accountCheckPending,
  initialFlow,
  paneView,
  refreshedFlow,
  signInAndMint,
  step,
} from "./device-flow.ts";
import type { WebdavLogin } from "./file-sync.ts";
import {
  addressText,
  decodeRecord,
  lineAddress,
  readFileSyncState,
  stopCloudFileSync,
  useCloudFileSync,
} from "./file-sync.ts";
import { copyPassword, fillPasswordField } from "./password-field.ts";
import type { StorageAnswer, StorageUsage } from "./storage-usage.ts";
import { readStorageUsage, usageView } from "./storage-usage.ts";
import {
  zoteroFileSyncPort as port,
  redrawZoteroFileSync,
} from "./zotero-port.ts";

import { l10nArgs, requireMessage } from "#lib/l10n.ts";
import { launchExternalUrl } from "#lib/launch-url.ts";

const logger = getLogger(["zotlit", "zotero", "cloud"]);

export type CloudRun = <A>(
  effect: Effect.Effect<A, never, HttpClient.HttpClient>,
) => Fiber.Fiber<A>;

export interface PaneOptions {
  readonly run: CloudRun;
  readonly line: WorkerLine;
  readonly clientVersion: string;
  readonly onClose: () => void;
}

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

function outcome<A>(fiber: Fiber.Fiber<A>): Promise<A | undefined> {
  const { promise, resolve, reject } = Promise.withResolvers<A | undefined>();
  fiber.addObserver((exit) => {
    if (Exit.isSuccess(exit)) resolve(exit.value);
    else if (Cause.hasInterruptsOnly(exit.cause)) resolve(undefined);
    else reject(Cause.squash(exit.cause));
  });
  return promise;
}

function hostName(): string | undefined {
  try {
    return Services.dns.myHostName || undefined;
  } catch {
    return undefined;
  }
}

async function nameOfThisComputer(): Promise<string> {
  const host = hostName();
  return credentialName(
    host
      ? await requireMessage("zotlit-cloud-credential-name", { host })
      : await requireMessage("zotlit-cloud-credential-name-fallback"),
  );
}

export function attachPane(root: Element, options: PaneOptions): Disposable {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view) throw new Error("the ZotLit pane has no window");
  const window = view;
  const ui = paneElements(doc);
  using stack = new DisposableStack();
  stack.defer(() => {
    ui.group.hidden = true;
  });
  let flow: Flow = initialFlow(readFileSyncState(port));
  let made: Redacted.Redacted<string> | undefined;
  let running: Fiber.Fiber<WebdavLogin | undefined> | undefined;
  let usage: StorageUsage = { _tag: "Reading" };
  let reading: Fiber.Fiber<StorageAnswer> | undefined;

  function showPassword(password: Redacted.Redacted<string> | undefined) {
    fillPasswordField(ui.password, password);
    ui.showPassword.hidden = password !== undefined;
  }

  function renderUsage(): void {
    const { line, action, note } = usageView(usage);
    setMessage(ui.usage, line);
    ui.files.hidden = action !== "files";
    ui.plans.hidden = action !== "plans";
    ui.usageNote.hidden = note === undefined;
    if (!note) return;
    setMessage(ui.usageRoom, note.text);
    ui.makeSpace.hidden = !note.makeSpace;
    ui.usageNote.style.fontWeight = note.strong ? "600" : "";
  }

  async function readUsage(): Promise<void> {
    if (flow._tag !== "InUse") return;
    reading?.interruptUnsafe();
    const fiber = options.run(readStorageUsage(port));
    reading = fiber;
    const answer = await outcome(fiber);
    if (reading !== fiber || answer === undefined) return;
    reading = undefined;
    usage = answer;
    renderUsage();
  }

  function renderInUse(justMade: boolean): void {
    const record = decodeRecord(port.readRecord());
    if (!record) return;
    renderUsage();
    const address = lineAddress(record.line);
    ui.url.value = addressText(address);
    setText(ui.urlNote, "zotlit-prefs-cloud-url-note", {
      scheme: `${address.scheme}://`,
    });
    ui.username.value = record.username;
    showPassword(justMade ? made : undefined);
  }

  function clearInUse(): void {
    reading?.interruptUnsafe();
    reading = undefined;
    usage = { _tag: "Reading" };
    ui.url.value = "";
    ui.username.value = "";
    showPassword(undefined);
  }

  function render(): void {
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
    if (view.inUse) renderInUse(view.inUse.justMade);
    else clearInUse();
  }

  function dispatch(event: FlowEvent): Flow {
    const next = step(flow, event);
    const pending = accountCheckPending(next);
    if (pending !== accountCheckPending(flow))
      port.setAccountCheckPending(pending);
    flow = next;
    render();
    return flow;
  }

  function refresh(): void {
    const next = refreshedFlow(flow, readFileSyncState(port));
    if (next !== flow) {
      flow = next;
      render();
    }
    void readUsage();
  }

  async function confirmReplacing(server: string): Promise<boolean> {
    const [title, message] = await Promise.all([
      requireMessage("zotlit-prefs-cloud-other-server-title"),
      requireMessage("zotlit-prefs-cloud-other-server-message", { server }),
    ]);
    return Services.prompt.confirm(window, title, message);
  }

  async function start(): Promise<void> {
    const state = readFileSyncState(port);
    if (state._tag === "InUse" || state._tag === "AccountCheck") {
      flow = initialFlow(state);
      render();
      return;
    }
    const otherServer = state._tag === "OtherServer" ? state.server : undefined;
    if (dispatch({ _tag: "Start", otherServer })._tag === "Confirm") {
      const confirmed = await confirmReplacing(otherServer ?? "");
      if (!confirmed) {
        dispatch({ _tag: "Cancel" });
        return;
      }
      dispatch({ _tag: "Confirmed" });
    }
    if (flow._tag !== "Requesting") return;
    const fiber = options.run(
      Effect.flatMap(Effect.promise(nameOfThisComputer), (credentialName) =>
        signInAndMint(
          {
            line: options.line,
            clientVersion: options.clientVersion,
            credentialName,
            openPage: launchExternalUrl,
          },
          dispatch,
        ),
      ),
    );
    running = fiber;
    const login = await outcome(fiber);
    running = undefined;
    if (!login) return;
    if (
      (await useCloudFileSync(port, options.line, login)) ===
      "password-not-saved"
    ) {
      dispatch({ _tag: "Failed", reason: "not-saved" });
      return;
    }
    await redrawZoteroFileSync(window);
    made = login.password;
    dispatch({ _tag: "Written" });
    await port.verify(window);
    dispatch({ _tag: "Verified" });
    void readUsage();
  }

  async function stop(): Promise<void> {
    await stopCloudFileSync(port);
    await redrawZoteroFileSync(window);
    made = undefined;
    dispatch({ _tag: "Stopped" });
  }

  async function passwordNow(): Promise<Redacted.Redacted<string> | undefined> {
    return made ?? (await port.readPassword(ui.username.value));
  }

  function act(name: string, action: () => Promise<void> | void) {
    return () => {
      Promise.resolve()
        .then(action)
        .catch((error: unknown) => {
          logger.error("file sync action failed", { action: name, error });
          dispatch({ _tag: "Failed", reason: "failed" });
        });
    };
  }

  const copy = (text: string) =>
    Zotero.Utilities.Internal.copyTextToClipboard(text);

  const handlers: [HTMLElement, () => void][] = [
    [ui.use, act("use", start)],
    [
      ui.cancel,
      act("cancel", () => {
        running?.interruptUnsafe();
        dispatch({ _tag: "Cancel" });
      }),
    ],
    [
      ui.open,
      act("open", () => {
        if (flow._tag === "Code") launchExternalUrl(flow.page);
      }),
    ],
    [
      ui.pricing,
      act("pricing", () =>
        launchExternalUrl(lineOrigins(options.line).pricingUrl),
      ),
    ],
    [
      ui.account,
      act("account", () =>
        launchExternalUrl(`${lineOrigins(options.line).accountOrigin}/account`),
      ),
    ],
    [
      ui.checked,
      act("account-checked", () => {
        dispatch({ _tag: "AccountChecked" });
      }),
    ],
    [ui.stop, act("stop", stop)],
    [
      ui.files,
      act("files", () => launchExternalUrl(lineOrigins(options.line).filesUrl)),
    ],
    [
      ui.plans,
      act("plans", () =>
        launchExternalUrl(lineOrigins(options.line).pricingUrl),
      ),
    ],
    [
      ui.showPassword,
      act("show-password", async () => showPassword(await passwordNow())),
    ],
    [ui.copyUrl, act("copy-url", () => copy(ui.url.value))],
    [ui.copyUsername, act("copy-username", () => copy(ui.username.value))],
    [
      ui.copyPassword,
      act("copy-password", async () => {
        const password = await passwordNow();
        if (password) copyPassword(password);
      }),
    ],
  ];
  for (const [element, handler] of handlers) {
    element.addEventListener("command", handler);
    stack.defer(() => element.removeEventListener("command", handler));
  }
  const onShowing = act("refresh", refresh);
  root.addEventListener("showing", onShowing);
  stack.defer(() => root.removeEventListener("showing", onShowing));
  root.addEventListener("unload", onUnload);
  stack.defer(() => root.removeEventListener("unload", onUnload));
  const syncEnded = Zotero.Notifier.registerObserver(
    {
      notify(event: string) {
        if (event === "finish") void readUsage();
      },
    },
    ["sync"],
    "zotlit-cloud-usage",
  );
  stack.defer(() => Zotero.Notifier.unregisterObserver(syncEnded));
  stack.defer(() => {
    running?.interruptUnsafe();
    reading?.interruptUnsafe();
    reading = undefined;
    made = undefined;
  });

  ui.group.hidden = false;
  render();
  const pane = stack.move();
  function onUnload() {
    pane.dispose();
    options.onClose();
  }
  return pane;
}
