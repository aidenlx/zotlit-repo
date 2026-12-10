import type { FluentMessageArgs } from "#lib/l10n.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import { getLogger } from "@logtape/logtape";
import { Redacted } from "effect";

import { PRICING_URL } from "@zotlit/cloud-contract";
import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

import { credentialName } from "./cloud-api.ts";
import type { FailReason, Flow, FlowEvent } from "./device-flow.ts";
import { initialFlow, signInAndMint, step } from "./device-flow.ts";
import {
  addressText,
  decodeRecord,
  lineAddress,
  readFileSyncState,
  stopCloudFileSync,
  useCloudFileSync,
} from "./file-sync.ts";
import type { SignInPage } from "./sign-in-page.ts";
import { zoteroFileSyncPort as port } from "./zotero-port.ts";

import { l10nArgs, requireMessage } from "#lib/l10n.ts";
import { launchExternalUrl } from "#lib/launch-url.ts";

const logger = getLogger(["zotlit", "zotero", "cloud"]);

const FAILURE_TEXT = {
  offline: "zotlit-prefs-cloud-failed-offline",
  denied: "zotlit-prefs-cloud-failed-denied",
  expired: "zotlit-prefs-cloud-failed-expired",
  "plan-required": "zotlit-prefs-cloud-failed-plan",
  "not-saved": "zotlit-prefs-cloud-failed-not-saved",
  failed: "zotlit-prefs-cloud-failed",
} as const satisfies Record<FailReason, FluentMessageId>;

const BUSY_TEXT: Partial<Record<Flow["_tag"], FluentMessageId>> = {
  Requesting: "zotlit-prefs-cloud-requesting",
  Minting: "zotlit-prefs-cloud-minting",
  Writing: "zotlit-prefs-cloud-verifying",
  Verifying: "zotlit-prefs-cloud-verifying",
};

export interface PaneOptions {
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
    username: input("zotlit-cloud-username"),
    password: input("zotlit-cloud-password"),
    showPassword: get("zotlit-cloud-show-password"),
    copyUrl: get("zotlit-cloud-copy-url"),
    copyUsername: get("zotlit-cloud-copy-username"),
    copyPassword: get("zotlit-cloud-copy-password"),
    stop: get("zotlit-cloud-stop"),
  };
}

const openPage = (page: SignInPage) => launchExternalUrl(page);

function sleepIn(window: Window, ms: number, signal: AbortSignal) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const id = window.setTimeout(resolve, ms);
  signal.addEventListener(
    "abort",
    () => {
      window.clearTimeout(id);
      reject(new Error("cancelled"));
    },
    { once: true },
  );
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
  let flow: Flow = { _tag: "Idle" };
  let made: Redacted.Redacted<string> | undefined;
  let running: AbortController | undefined;

  function showPassword(password: Redacted.Redacted<string> | undefined) {
    ui.password.type = password ? "text" : "password";
    ui.password.value = password ? Redacted.value(password) : "";
    ui.showPassword.hidden = password !== undefined;
  }

  function renderInUse(justMade: boolean): void {
    const record = decodeRecord(port.readRecord());
    if (!record) return;
    const address = lineAddress(record.line);
    ui.url.value = addressText(address);
    setText(ui.urlNote, "zotlit-prefs-cloud-url-note", {
      scheme: `${address.scheme}://`,
    });
    ui.username.value = record.username;
    showPassword(justMade ? made : undefined);
  }

  function clearInUse(): void {
    ui.url.value = "";
    ui.username.value = "";
    showPassword(undefined);
  }

  function render(): void {
    const tag = flow._tag;
    ui.idle.hidden = tag !== "Idle" && tag !== "Failed";
    ui.failed.hidden = tag !== "Failed";
    ui.code.hidden = tag !== "Code";
    ui.inUse.hidden = tag !== "InUse";
    const busy = BUSY_TEXT[tag];
    ui.status.hidden = busy === undefined;
    if (busy) setText(ui.status, busy);
    if (flow._tag === "Failed") {
      setText(ui.error, FAILURE_TEXT[flow.reason]);
      ui.pricing.hidden = flow.reason !== "plan-required";
      ui.account.hidden = flow.reason !== "not-saved";
    }
    if (flow._tag === "Code") ui.userCode.value = flow.userCode;
    if (flow._tag === "InUse") renderInUse(flow.justMade);
    else clearInUse();
  }

  function dispatch(event: FlowEvent): Flow {
    flow = step(flow, event);
    render();
    return flow;
  }

  function refresh(): void {
    const state = readFileSyncState(port);
    if ((flow._tag === "InUse") === (state._tag === "InUse")) return;
    if (flow._tag !== "Idle" && flow._tag !== "Failed" && flow._tag !== "InUse")
      return;
    flow = initialFlow(state);
    render();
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
    if (state._tag === "InUse") {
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
    // The add-on scope has no AbortController; the pane window has one.
    const aborter = new window.AbortController();
    running = aborter;
    const login = await signInAndMint(
      {
        line: options.line,
        clientVersion: options.clientVersion,
        credentialName: await nameOfThisComputer(),
        fetch: (url, init) => fetch(url, init),
        sleep: (ms, signal) => sleepIn(window, ms, signal),
        now: () => Date.now(),
        openPage,
        signal: aborter.signal,
      },
      dispatch,
    );
    running = undefined;
    if (!login) return;
    if (
      (await useCloudFileSync(port, options.line, login)) ===
      "password-not-saved"
    ) {
      dispatch({ _tag: "Failed", reason: "not-saved" });
      return;
    }
    made = login.password;
    dispatch({ _tag: "Written" });
    await port.verify(window);
    dispatch({ _tag: "Verified" });
  }

  async function stop(): Promise<void> {
    await stopCloudFileSync(port);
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
        running?.abort();
        dispatch({ _tag: "Cancel" });
      }),
    ],
    [
      ui.open,
      act("open", () => {
        if (flow._tag === "Code") openPage(flow.page);
      }),
    ],
    [ui.pricing, act("pricing", () => launchExternalUrl(PRICING_URL))],
    [
      ui.account,
      act("account", () =>
        launchExternalUrl(`${lineOrigins(options.line).accountOrigin}/account`),
      ),
    ],
    [ui.stop, act("stop", stop)],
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
        if (password) copy(Redacted.value(password));
      }),
    ],
  ];
  for (const [element, handler] of handlers) {
    element.addEventListener("command", handler);
  }
  const onShowing = act("refresh", refresh);
  root.addEventListener("showing", onShowing);

  const pane: Disposable = {
    [Symbol.dispose]() {
      running?.abort();
      made = undefined;
      for (const [element, handler] of handlers) {
        element.removeEventListener("command", handler);
      }
      root.removeEventListener("showing", onShowing);
      root.removeEventListener("unload", onUnload);
      ui.group.hidden = true;
    },
  };
  function onUnload() {
    pane[Symbol.dispose]();
    options.onClose();
  }
  root.addEventListener("unload", onUnload);

  ui.group.hidden = false;
  render();
  act("open-pane", () => {
    flow = initialFlow(readFileSyncState(port));
    render();
  })();
  return pane;
}
