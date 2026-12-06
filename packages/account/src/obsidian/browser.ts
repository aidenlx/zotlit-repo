import type { PageEnd } from "#core/ports.ts";
import { Effect, Layer, Ref } from "effect";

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
  closedByUser: boolean,
): boolean {
  return !(
    platform.isAndroidApp &&
    (end === "returned-by-link" || closedByUser)
  );
}

export function closeSignInPage(page: BrowserPage): Effect.Effect<void> {
  return Effect.promise(() => closeInAppBrowser(page).catch(() => undefined));
}

const watchClosedByUser = (page: BrowserPage, closedByUser: Ref.Ref<boolean>) =>
  Effect.gen(function* () {
    const browser = inAppBrowser(page);
    if (!browser?.addListener) return;
    const context = yield* Effect.context<never>();
    const run = Effect.runSyncWith(context);
    yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () =>
          browser.addListener?.("browserFinished", () => {
            run(Ref.set(closedByUser, true));
          }),
        catch: () => "unwatched" as const,
      }),
      (handle) =>
        Effect.tryPromise({
          try: async () => {
            await handle?.remove();
          },
          catch: () => "unremoved" as const,
        }).pipe(Effect.ignore),
    ).pipe(Effect.ignore);
  });

export const makeBrowser = Effect.fn("makeBrowser")(function* (
  page: BrowserPage,
  platform: { readonly isAndroidApp: boolean },
) {
  const closedByUser = yield* Ref.make(false);
  yield* watchClosedByUser(page, closedByUser);
  return Browser.of({
    open: Effect.fn("Browser.open")((url) =>
      openSignInPage(page, url).pipe(
        Effect.andThen(Ref.set(closedByUser, false)),
      ),
    ),
    close: Effect.fn("Browser.close")((end) =>
      Ref.get(closedByUser).pipe(
        Effect.flatMap((closed) =>
          closesInAppBrowser(platform, end, closed)
            ? closeSignInPage(page)
            : Effect.void,
        ),
      ),
    ),
    endSession: Effect.fn("Browser.endSession")((url) =>
      openSessionEndPage(page, url).pipe(
        Effect.andThen(Ref.set(closedByUser, false)),
      ),
    ),
  });
});

export const layerBrowser = Layer.effect(
  Browser,
  Effect.flatMap(ObsidianEnv, ({ platform }) => makeBrowser(window, platform)),
);
