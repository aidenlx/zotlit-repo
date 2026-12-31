import type { PageEnd } from "#core/ports.ts";
import { it } from "@effect/vitest";
import { Effect, Fiber, Option, Stream } from "effect";
import { expect, expectTypeOf } from "vitest";

import { accountPage } from "@zotlit/device-grant/cloud.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";

import type { BrowserPage } from "./browser.ts";
import {
  closeSignInPage,
  makeBrowser,
  openSessionEndPage,
  openSignInPage,
} from "./browser.ts";

import { SCRIPTED_CLOUD } from "#__fixtures__/scripted-cloud.ts";

const SIGN_IN = Option.getOrThrow(
  accountPage(
    SCRIPTED_CLOUD,
    "https://account.test/api/auth/oauth2/authorize?state=s",
  ),
);

function page(inApp?: "answers" | "refuses") {
  const calls: string[] = [];
  const answer = (call: string) => {
    calls.push(call);
    return inApp === "refuses"
      ? Promise.reject(new Error("refused"))
      : Promise.resolve();
  };
  const value: BrowserPage = {
    open: (url) => {
      calls.push(`window.open ${url}`);
      return null;
    },
    ...(inApp
      ? {
          Capacitor: {
            Plugins: {
              Browser: {
                open: ({ url }: { readonly url: string }) =>
                  answer(`in-app open ${url}`),
                close: () => answer("in-app close"),
              },
            },
          },
        }
      : {}),
  };
  return { value, calls };
}

it.effect(
  "opens the sign-in page in the in-app browser of Obsidian Mobile, which needs no tap that is still in progress",
  () =>
    Effect.gen(function* () {
      const mobile = page("answers");
      yield* openSignInPage(mobile.value, SIGN_IN);
      expect(mobile.calls).toEqual([`in-app open ${SIGN_IN}`]);
    }),
);

it.effect(
  "opens the sign-in page with window.open on a page with no in-app browser",
  () =>
    Effect.gen(function* () {
      const desktop = page();
      yield* openSignInPage(desktop.value, SIGN_IN);
      expect(desktop.calls).toEqual([`window.open ${SIGN_IN}`]);
    }),
);

it.effect(
  "closes the in-app browser, and does nothing on a page with none",
  () =>
    Effect.gen(function* () {
      const mobile = page("answers");
      const desktop = page();
      yield* closeSignInPage(mobile.value);
      yield* closeSignInPage(desktop.value);
      expect(mobile.calls).toEqual(["in-app close"]);
      expect(desktop.calls).toEqual([]);
    }),
);

it.effect(
  "fails the open when the in-app browser refuses it, with no second page from window.open, and goes on when it refuses to close",
  () =>
    Effect.gen(function* () {
      const mobile = page("refuses");
      const opened = yield* Effect.flip(openSignInPage(mobile.value, SIGN_IN));
      yield* closeSignInPage(mobile.value);
      expect(opened._tag).toBe("BrowserOpenFailed");
      expect(mobile.calls).toEqual([`in-app open ${SIGN_IN}`, "in-app close"]);
    }),
);

it.effect(
  "uses window.open on a page whose in-app browser has no open to call",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const partial: BrowserPage = {
        Capacitor: { Plugins: { Browser: {} } },
        open: (url) => {
          calls.push(`window.open ${url}`);
          return null;
        },
      };
      yield* openSignInPage(partial, SIGN_IN);
      yield* closeSignInPage(partial);
      expect(calls).toEqual([`window.open ${SIGN_IN}`]);
    }),
);

it.effect(
  "leaves the in-app browser of Android to the obsidian:// link that ended its page, and closes it on iOS and when a live page ends in the plugin",
  () =>
    Effect.gen(function* () {
      const closes = (isAndroidApp: boolean, end: PageEnd) =>
        Effect.gen(function* () {
          const mobile = page("answers");
          yield* makeBrowser(mobile.value, { isAndroidApp }).close(end);
          return mobile.calls;
        });

      const androidReturn = yield* closes(true, "returned-by-link");
      const androidEnd = yield* closes(true, "ended-in-plugin");
      const otherReturn = yield* closes(false, "returned-by-link");
      const otherEnd = yield* closes(false, "ended-in-plugin");
      expect(androidReturn).toEqual([]);
      expect(androidEnd).toEqual(["in-app close"]);
      expect(otherReturn).toEqual(["in-app close"]);
      expect(otherEnd).toEqual(["in-app close"]);
    }),
);

function watchedPage() {
  const calls: string[] = [];
  const finished: (() => void)[] = [];
  const value: BrowserPage = {
    open: () => null,
    Capacitor: {
      Plugins: {
        Browser: {
          open: async ({ url }) => {
            calls.push(`in-app open ${url}`);
          },
          close: async () => {
            calls.push("in-app close");
          },
          addListener: async (event, listener) => {
            calls.push(`listen ${event}`);
            finished.push(listener);
            return {
              remove: async () => {
                calls.push(`unlisten ${event}`);
              },
            };
          },
        },
      },
    },
  };
  return {
    value,
    calls,
    closeByHand: () => {
      for (const listener of finished) listener();
    },
  };
}

it.effect(
  "reports each page that the user closed with Back, and removes its listener when nobody watches any more",
  () =>
    Effect.gen(function* () {
      const android = watchedPage();
      const browser = makeBrowser(android.value, { isAndroidApp: true });
      const closes = yield* browser.closedByUser.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* browser.open(SIGN_IN);
      android.closeByHand();
      yield* browser.open(SIGN_IN);
      android.closeByHand();
      const closed = yield* Fiber.join(closes);
      expect(closed).toEqual([undefined, undefined]);
      expect(android.calls).toEqual([
        "listen browserFinished",
        `in-app open ${SIGN_IN}`,
        `in-app open ${SIGN_IN}`,
        "unlisten browserFinished",
      ]);
    }),
);

it.effect.each([
  {
    device: "Android, where the window returns with the close",
    isAndroidApp: true,
    reported: 0,
  },
  {
    device: "iOS, where the page is a sheet over the window",
    isAndroidApp: false,
    reported: 1,
  },
])(
  "reports $reported closes without a return for a page that the user closed on $device",
  ({ isAndroidApp, reported }) =>
    Effect.gen(function* () {
      const device = watchedPage();
      const browser = makeBrowser(device.value, { isAndroidApp });
      let closes = 0;
      yield* Stream.runForEach(browser.closedWithoutReturn, () =>
        Effect.sync(() => {
          closes += 1;
        }),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      yield* browser.open(SIGN_IN);
      device.closeByHand();
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(closes).toBe(reported);
    }).pipe(Effect.scoped),
);

it.effect("reports no close by the user on a page with no in-app browser", () =>
  Effect.gen(function* () {
    const browser = makeBrowser(page().value, { isAndroidApp: false });
    const closed = yield* Stream.runCollect(browser.closedByUser);
    expect(closed).toEqual([]);
  }),
);

const END_SESSION = "https://account.test/api/auth/oauth2/end-session";

it.effect(
  "opens the sign-out page of the cloud in the in-app browser of Obsidian Mobile, fails and logs a refused open, and logs a page with no in-app browser",
  () =>
    Effect.gen(function* () {
      const mobile = page("answers");
      const refusing = page("refuses");
      const desktop = page();
      using logs = captureLogRecords();
      yield* openSessionEndPage(mobile.value, END_SESSION);
      const refused = yield* openSessionEndPage(
        refusing.value,
        END_SESSION,
      ).pipe(Effect.flip);
      yield* openSessionEndPage(desktop.value, END_SESSION);
      expect(logs.records.map(({ level, text }) => `${level} ${text}`)).toEqual(
        [
          "warning Could not open the sign-out page of the cloud",
          "info Opened no sign-out page of the cloud, because this page has no in-app browser",
        ],
      );
      expect(mobile.calls).toEqual([`in-app open ${END_SESSION}`]);
      expect(refusing.calls).toEqual([`in-app open ${END_SESSION}`]);
      expect(refused._tag).toBe("BrowserOpenFailed");
      expect(desktop.calls).toEqual([]);
    }),
);

it("takes only an address on the account site, so an unchecked string cannot reach the browser", () => {
  const browser = makeBrowser(page().value, { isAndroidApp: false });

  expectTypeOf<string>().not.toExtend<Parameters<typeof browser.open>[0]>();
  expectTypeOf<string>().not.toExtend<Parameters<typeof openSignInPage>[1]>();
});
