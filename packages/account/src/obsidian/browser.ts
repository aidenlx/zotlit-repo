import type { PageEnd } from "#core/ports.ts";
import { Effect, Layer } from "effect";

import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";

import { Browser, BrowserOpenFailed } from "#core/ports.ts";

interface InAppBrowser {
  readonly open?: (options: { readonly url: string }) => Promise<unknown>;
  readonly close?: () => Promise<unknown>;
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
  url: string,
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

export const layerBrowser = Layer.effect(
  Browser,
  Effect.map(ObsidianEnv, ({ platform }) =>
    Browser.of({
      open: Effect.fn("Browser.open")((url) => openSignInPage(window, url)),
      close: Effect.fn("Browser.close")((end) =>
        closesInAppBrowser(platform, end)
          ? closeSignInPage(window)
          : Effect.void,
      ),
      endSession: Effect.fn("Browser.endSession")((url) =>
        openSessionEndPage(window, url),
      ),
    }),
  ),
);
