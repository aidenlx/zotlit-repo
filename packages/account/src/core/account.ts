import {
  Clock,
  Context,
  Duration,
  Effect,
  FiberHandle,
  Layer,
  Option,
  Redacted,
  Semaphore,
  Stream,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { HttpClient } from "effect/http";

import {
  OAUTH_CLIENT_ID,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
} from "@zotlit/cloud-contract";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { run } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { AccountApi } from "./api.ts";
import { makeAccountApi } from "./api.ts";
import type { CloudConfig, CloudPage } from "./cloud.ts";
import { cloudPageUrl } from "./cloud.ts";
import { oauthClient } from "./oauth.ts";
import type { BrowserOpenFailed, PageEnd } from "./ports.ts";
import { Browser, PendingStore } from "./ports.ts";
import { failedRead } from "./read-failure.ts";
import { makeRevocationQueue } from "./revocation-queue.ts";
import { makeSession } from "./session.ts";
import type { PageOwner } from "./sheet.ts";
import { SheetEvent, SheetMachine } from "./sheet.ts";
import { makeSignInAttempt } from "./sign-in-attempt.ts";
import type { AccountState, CallbackOutcome, CallbackParams } from "./state.ts";
import type { Warning } from "./state.ts";
import { AccountEvent, AccountMachine, accountStateOf } from "./state.ts";

export class Account extends Context.Service<
  Account,
  {
    readonly state: Effect.Effect<AccountState>;
    readonly changes: Stream.Stream<AccountState>;
    readonly signIn: Effect.Effect<void>;
    readonly continueSignIn: Effect.Effect<void>;
    readonly signInWithCode: Effect.Effect<void>;
    readonly cancelSignIn: Effect.Effect<void>;
    readonly openCodePage: Effect.Effect<void, BrowserOpenFailed>;
    openCloudPage(page: CloudPage): Effect.Effect<void, BrowserOpenFailed>;
    receiveCallback(params: CallbackParams): Effect.Effect<CallbackOutcome>;
    receiveSignedOut(state: string | undefined): Effect.Effect<void>;
    readonly reload: Effect.Effect<void>;
    readonly signOut: Effect.Effect<void>;
    readonly api: AccountApi;
  }
>()("zotlit/account/Account") {}

interface AccountOptions {
  readonly vaultId: string;
  readonly clientVersion: string;
  readonly config: Effect.Effect<CloudConfig>;
}

const endSessionUrl = (
  { issuer }: CloudConfig,
  idToken: Option.Option<Redacted.Redacted>,
  state: string,
) =>
  `${issuer}/oauth2/end-session?${new URLSearchParams({
    ...Option.match(idToken, {
      onNone: () => ({}),
      onSome: (token) => ({ id_token_hint: Redacted.value(token) }),
    }),
    client_id: OAUTH_CLIENT_ID,
    post_logout_redirect_uri: OAUTH_POST_LOGOUT_REDIRECT_URI,
    state,
  })}`;

const retryAtOf = (warning: Warning) =>
  warning._tag === "TooMany" || warning._tag === "Unavailable"
    ? Option.some(warning.retryAt)
    : Option.none();

export const layerAccount = (options: AccountOptions) =>
  Layer.effect(
    Account,
    Effect.gen(function* () {
      const pending = yield* PendingStore;
      const browser = yield* Browser;
      const http = yield* HttpClient.HttpClient;
      const clientFor = yield* oauthClient;
      const random = yield* SecureRandom.SecureRandom;
      const retryWait = yield* FiberHandle.make<void, never>();
      const machine = yield* run(AccountMachine);
      const revocationQueue = yield* makeRevocationQueue({ clientFor });
      const sheet = yield* run(SheetMachine);
      const tokenLock = yield* Semaphore.make(1);
      const session = yield* makeSession({
        clientFor,
        lock: tokenLock,
        ended: (end) =>
          Effect.option(
            machine.send(
              end === "renewal-lost"
                ? AccountEvent.RenewalLost()
                : AccountEvent.SessionEndedByServer(),
            ),
          ).pipe(Effect.andThen(FiberHandle.clear(retryWait))),
      });

      const state = Effect.zipWith(
        machine.state,
        revocationQueue.state,
        (row, vault) => accountStateOf(row, vault),
      );
      const changes = Stream.zipLatestWith(
        machine.changes,
        revocationQueue.changes,
        (row, vault) => accountStateOf(row, vault),
      ).pipe(Stream.changes);

      yield* Effect.forkScoped(
        Stream.runForEach(browser.closedByUser, () =>
          Effect.option(sheet.send(SheetEvent.AndroidBack())),
        ),
      );

      const openPage = (owner: PageOwner) =>
        Effect.option(sheet.send(SheetEvent.PageOpened(owner)));

      const forgetPage = (owner: PageOwner) =>
        Effect.option(sheet.send(SheetEvent.PageClosed(owner)));

      const showPage = <E>(owner: PageOwner, open: Effect.Effect<void, E>) =>
        openPage(owner).pipe(
          Effect.andThen(open),
          Effect.tapError(() => forgetPage(owner)),
        );

      const closePage = (owner: PageOwner, end: PageEnd) =>
        forgetPage(owner).pipe(
          Effect.flatMap((closed) =>
            Option.isSome(closed) ? browser.close(end) : Effect.void,
          ),
        );

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const owner = yield* sheet.state;
          if (owner._tag === "Open") yield* closePage(owner, "ended-in-plugin");
          const current = yield* machine.state;
          if (current._tag === "SigningIn")
            yield* pending.end(current.attempt.id);
        }),
      );

      const apply = (event: AccountEvent) => Effect.option(machine.send(event));

      const newAttemptId = Effect.map(random.randomBytes(16), (bytes) =>
        Base64Url.encode(bytes),
      );

      const requests = yield* makeAccountApi({
        http,
        clientVersion: options.clientVersion,
        access: session.access,
      });

      const api: AccountApi = { me: session.readMe(requests.me) };

      const waitUntil = (retryAt: number, ended: AccountEvent) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          yield* Effect.sleep(Duration.millis(Math.max(0, retryAt - now)));
          yield* apply(ended);
        });

      const readFor = (session: string) =>
        api.me.pipe(
          Effect.map((read) =>
            AccountEvent.AccountLoaded({ session, me: read }),
          ),
          Effect.catch((error) => {
            const { warning, category, status, code, requestId } =
              failedRead(error);
            return Effect.logWarning("Could not read the account").pipe(
              Effect.annotateLogs({
                operation: "read-account",
                category,
                ...(status === undefined ? {} : { status }),
                ...(code === undefined ? {} : { code }),
                ...(requestId === undefined ? {} : { requestId }),
              }),
              Effect.as(AccountEvent.AccountLoadFailed({ session, warning })),
            );
          }),
          Effect.flatMap((event) =>
            Effect.flatMap(apply(event), (applied) =>
              event._tag === "AccountLoadFailed" && Option.isSome(applied)
                ? Option.match(retryAtOf(event.warning), {
                    onNone: () => Effect.void,
                    onSome: (retryAt) =>
                      Effect.asVoid(
                        FiberHandle.run(
                          retryWait,
                          waitUntil(
                            retryAt,
                            AccountEvent.RetryTimePasses({ retryAt }),
                          ),
                        ),
                      ),
                  })
                : Effect.void,
            ),
          ),
        );

      const load = Effect.flatMap(machine.state, (current) =>
        current._tag === "SignedIn" ? readFor(current.session) : Effect.void,
      ).pipe(withLogCategory("account"));

      const attempt = yield* makeSignInAttempt({
        vaultId: options.vaultId,
        cloud: options.config,
        clientFor,
        lock: tokenLock,
        row: machine,
        begin: session.beginInLock,
        signedIn: load,
        newAttemptId,
        waitUntil,
        pages: { open: openPage, show: showPage, close: closePage },
      });

      const config = yield* options.config;
      const restored = yield* session.restore(
        config,
        Effect.flatMap(newAttemptId, (sessionId) =>
          apply(AccountEvent.SessionRestored({ session: sessionId })),
        ),
      );
      if (restored === "usable") yield* Effect.forkScoped(load);
      yield* revocationQueue.restore(config);
      yield* attempt.restore(restored !== "absent");

      const reload = Effect.gen(function* () {
        const checking = yield* apply(AccountEvent.YouCheckAgain());
        if (Option.isSome(checking)) yield* load;
      }).pipe(Effect.withSpan("Account.reload"));

      const signOut = Effect.gen(function* () {
        const left = yield* Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const ended = yield* session.endInLock;
            if (Option.isNone(ended)) return Option.none();
            const { config, mark, record } = ended.value;
            const queued = yield* revocationQueue.queue(mark, record);
            yield* apply(AccountEvent.SignOutRequested());
            yield* FiberHandle.clear(retryWait);
            return Option.some({
              config,
              queued,
              hint: Option.flatMap(record, ({ idToken }) => idToken),
            });
          }),
        );
        if (Option.isNone(left)) return;
        const { config, queued, hint } = left.value;
        const owner = {
          flow: "sign-out",
          state: yield* newAttemptId,
        } as const;
        yield* showPage(
          owner,
          browser.endSession(endSessionUrl(config, hint, owner.state)),
        ).pipe(Effect.ignore);
        if (queued) yield* revocationQueue.settle(config);
      }).pipe(Effect.withSpan("Account.signOut"), withLogCategory("account"));

      const openCloudPage = Effect.fn("Account.openCloudPage")(function* (
        cloudPage: CloudPage,
      ) {
        const cloud = yield* session.config;
        if (Option.isNone(cloud)) return;
        yield* browser.open(cloudPageUrl(cloud.value, cloudPage));
      });

      const receiveSignedOut = (signedOutState: string | undefined) =>
        (signedOutState
          ? closePage(
              { flow: "sign-out", state: signedOutState },
              "returned-by-link",
            )
          : Effect.void
        ).pipe(Effect.withSpan("Account.receiveSignedOut"));

      return Account.of({
        state,
        changes,
        signIn: attempt.signIn,
        continueSignIn: attempt.continueSignIn,
        signInWithCode: attempt.signInWithCode,
        cancelSignIn: attempt.cancel,
        openCodePage: attempt.openCodePage,
        openCloudPage,
        receiveCallback: attempt.receiveCallback,
        receiveSignedOut,
        reload,
        signOut,
        api,
      });
    }),
  ).pipe(Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));
