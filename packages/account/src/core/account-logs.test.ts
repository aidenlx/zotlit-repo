import { assert, describe, it } from "@effect/vitest";
import { Context, Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { onTestFinished, vi } from "vitest";

import {
  enableStartupLogging,
  logServices,
  releaseLogOutputs,
} from "@zotlit/plugin-kernel/effect-log.ts";

import { Account, layerAccount } from "./account.ts";
import { layerMemoryTokenStore } from "./token-store.ts";

import { fetchCloud } from "#__fixtures__/fetch-cloud.ts";
import { textIn } from "#__fixtures__/log-values.ts";
import { memoryPendingStore, recordingBrowser } from "#__fixtures__/ports.ts";
import { SCRIPTED_CLOUD } from "#__fixtures__/scripted-cloud.ts";

const SECRETS = {
  code: "CodeMarker",
  access: "AccessMarker",
  refresh: "RefreshMarker",
  body: "BodyMarker",
};
const granted = () =>
  Response.json({
    access_token: SECRETS.access,
    refresh_token: SECRETS.refresh,
    token_type: "Bearer",
    expires_in: 900,
  });
const rejected = () =>
  Response.json(
    { error: "invalid_grant", error_description: SECRETS.body },
    { status: 400 },
  );

describe("what the account writes to the console of the plugin", () => {
  it.effect("names each failed request and holds no credential of it", () => {
    const consoles = (
      ["log", "info", "debug", "warn", "error", "trace"] as const
    ).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    enableStartupLogging();
    onTestFinished(() => {
      releaseLogOutputs();
      for (const spy of consoles) spy.mockRestore();
    });
    return Effect.gen(function* () {
      const cloud = fetchCloud();
      const pending = memoryPendingStore();
      const browser = recordingBrowser();
      const context = yield* Layer.build(
        layerAccount({
          vaultId: "vault-a",
          clientVersion: "2.3.0",
          config: Effect.succeed(SCRIPTED_CLOUD),
        }).pipe(
          Layer.provide([
            pending.layer,
            browser.layer,
            layerMemoryTokenStore,
            cloud.layer,
          ]),
        ),
      );
      const service = Context.get(context, Account);
      const verifiers: string[] = [];
      const signInWith = Effect.gen(function* () {
        yield* service.signIn;
        verifiers.push(...pending.verifiers.values());
        yield* service.receiveCallback({
          state: new URL(browser.opened.at(-1)!).searchParams.get("state")!,
          code: SECRETS.code,
          iss: SCRIPTED_CLOUD.issuer,
        });
      });

      cloud.script.token = rejected;
      yield* signInWith;
      cloud.script.token = () => new Response(SECRETS.body);
      yield* signInWith;
      cloud.script.token = () => Promise.reject(new TypeError(SECRETS.body));
      yield* signInWith;
      cloud.script.token = granted;
      cloud.script.me = () => new Response(SECRETS.body, { status: 500 });
      yield* signInWith;
      yield* TestClock.adjust(Duration.minutes(16));
      cloud.script.token = rejected;
      yield* service.reload;

      const written = consoles.flatMap((spy) => spy.mock.calls);
      const text = textIn(written);
      assert.lengthOf(verifiers, 4);
      for (const secret of [...Object.values(SECRETS), ...verifiers])
        assert.notInclude(text, secret);
      assert.lengthOf(written, 6);
      for (const part of ["exchange", "refresh", "read-account", "refused"])
        assert.include(text, part);
    }).pipe(Effect.provide(logServices));
  });
});
