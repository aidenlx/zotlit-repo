import type { AccountPage } from "#core/cloud.ts";
import type { PageEnd } from "#core/ports.ts";
import { Effect, Layer, Queue, Stream } from "effect";

import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";

import { Browser, BrowserOpenFailed } from "#core/ports.ts";

interface ListenerHandle {
  readonly remove: () => unknown;
}

interface InAppBrowser {
  readonly open?: (options: { readonly url: string }) => Promise<unknown>;
  readonly close?: () => Promise<unknown>;
  readonly addListener?: (
    event: "browserFinished",
    listener: () => void,
  ) => ListenerHandle | PromiseLike<ListenerHandle>;
}

export interface BrowserPage {
  readonly Capacitor?: {
    readonly Plugins?: { readonly Browser?: InAppBrowser };
  };
  open(url: string): unknown;
}

const inAppBrowser = (page: BrowserPage) => page.Capacitor?.Plugins?.Browser;

export function openSignInPage(
  page: BrowserPage,
  url: AccountPage,
): Effect.Effect<void, BrowserOpenFailed> {
  const browser = inAppBrowser(page);
  if (!browser?.open)
    return Effect.sync(() => {
      page.open(url);
    });
  return Effect.tryPromise({
    try: async () => {
      await browser.open?.({ url });
    },
    catch: () => BrowserOpenFailed.make({}),
  });
}

const closeInAppBrowser = async (page: BrowserPage) => {
  await inAppBrowser(page)?.close?.();
};

const endSessionLog = (log: Effect.Effect<void>) =>
  log.pipe(Effect.annotateLogs({ operation: "end-session" }));

export function openSessionEndPage(
  page: BrowserPage,
  url: string,
): Effect.Effect<void, BrowserOpenFailed> {
  const browser = inAppBrowser(page);
  const open = browser?.open?.bind(browser);
  if (!open)
    return endSessionLog(
      Effect.logInfo(
        "Opened no sign-out page of the cloud, because this page has no in-app browser",
      ),
    );
  return Effect.tryPromise({
    try: () => open({ url }),
    catch: () => BrowserOpenFailed.make({}),
  }).pipe(
    Effect.asVoid,
    Effect.tapError(() =>
      endSessionLog(
        Effect.logWarning("Could not open the sign-out page of the cloud"),
      ),
    ),
  );
}

export function closesInAppBrowser(
  platform: { readonly isAndroidApp: boolean },
  end: PageEnd,
): boolean {
  return !(platform.isAndroidApp && end === "returned-by-link");
}

export function closeSignInPage(page: BrowserPage): Effect.Effect<void> {
  return Effect.promise(() => closeInAppBrowser(page).catch(() => undefined));
}

export const closedByUser = (page: BrowserPage): Stream.Stream<void> => {
  const browser = inAppBrowser(page);
  const addListener = browser?.addListener?.bind(browser);
  if (!addListener) return Stream.empty;
  return Stream.callback<void>((queue) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: async () =>
          addListener("browserFinished", () => {
            Queue.offerUnsafe(queue, undefined);
          }),
        catch: () => "unwatched" as const,
      }),
      (handle) =>
        Effect.tryPromise({
          try: async () => {
            await handle.remove();
          },
          catch: () => "unremoved" as const,
        }).pipe(Effect.ignore),
    ).pipe(Effect.ignore),
  );
};

export const makeBrowser = (
  page: BrowserPage,
  platform: { readonly isAndroidApp: boolean },
) =>
  Browser.of({
    open: Effect.fn("Browser.open")((url) => openSignInPage(page, url)),
    close: Effect.fn("Browser.close")((end) =>
      closesInAppBrowser(platform, end) ? closeSignInPage(page) : Effect.void,
    ),
    endSession: Effect.fn("Browser.endSession")((url) =>
      openSessionEndPage(page, url),
    ),
    closedByUser: closedByUser(page),
  });

export const layerBrowser = Layer.effect(
  Browser,
  Effect.map(ObsidianEnv, ({ platform }) => makeBrowser(window, platform)),
);
