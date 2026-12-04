import { Effect, Layer } from "effect";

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

export function closeSignInPage(page: BrowserPage): Effect.Effect<void> {
  return Effect.promise(() => closeInAppBrowser(page).catch(() => undefined));
}

export const layerBrowser = Layer.succeed(
  Browser,
  Browser.of({
    open: Effect.fn("Browser.open")((url) => openSignInPage(window, url)),
    close: Effect.suspend(() => closeSignInPage(window)).pipe(
      Effect.withSpan("Browser.close"),
    ),
  }),
);
