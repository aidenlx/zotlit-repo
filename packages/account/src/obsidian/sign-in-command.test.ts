import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, SubscriptionRef } from "effect";
import type { Command } from "obsidian";
import { describe } from "vitest";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { layerSignInCommand } from "./sign-in-command.ts";
import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import { cloudConfig } from "#core/cloud.ts";
import { AccountRead, AccountState, Via } from "#core/state.ts";

const harness = Effect.fnUntraced(function* (initial: AccountState) {
  const commands: Command[] = [];
  const started: { win: Window; origin: string }[] = [];
  const state = yield* SubscriptionRef.make(initial);
  yield* Layer.build(
    layerSignInCommand.pipe(
      Layer.provide([
        Layer.succeed(
          PluginHost,
          stubService<PluginHost["Service"]>("PluginHost", {
            addCommand: (command: Command) =>
              Effect.sync(() => {
                commands.push(command);
                return command;
              }),
          }),
        ),
        Layer.mock(Account)({
          state: SubscriptionRef.get(state),
          api: stubService<Account["Service"]["api"]>("Account.api", {}),
        }),
        Layer.mock(SignInSurface)({
          start: (win, origin) =>
            Effect.sync(() => {
              started.push({ win, origin });
            }),
        }),
      ]),
    ),
  );
  return { command: commands[0]!, started };
});

describe("the Sign in command", () => {
  it.effect.each([
    [
      "signed out",
      AccountState.SignedOut({ notice: "none", revocationPending: false }),
    ],
    [
      "a sign-in waits",
      AccountState.SigningIn({
        attempt: {
          id: "state-1",
          config: cloudConfig("beta"),
          via: Via.Browser(),
        },
      }),
    ],
  ] as const)(
    "is offered while %s and opens the Sign-in dialog in the active window",
    ([, state]) =>
      Effect.gen(function* () {
        const { command, started } = yield* harness(state);
        expect(command).toMatchObject({
          id: "sign-in",
          name: m.command_account_sign_in_name(),
        });

        expect(command.checkCallback!(true)).toBe(true);
        expect(started).toEqual([]);
        expect(command.checkCallback!(false)).toBe(true);
        expect(started).toEqual([{ win: activeWindow, origin: "elsewhere" }]);
      }),
  );

  it.effect("is not offered while signed in", () =>
    Effect.gen(function* () {
      const { command, started } = yield* harness(
        AccountState.SignedIn({
          account: AccountRead.Loading({ last: Option.none() }),
        }),
      );

      expect(command.checkCallback!(true)).toBe(false);
      expect(command.checkCallback!(false)).toBe(false);
      expect(started).toEqual([]);
    }),
  );
});
