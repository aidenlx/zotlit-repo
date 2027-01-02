import {
  Clock,
  Context,
  Duration,
  Effect,
  FiberHandle,
  Layer,
  Option,
  Queue,
  Stream,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { HttpClient } from "effect/http";

import type { CloudConfig, CloudPage } from "@zotlit/device-grant/cloud.ts";
import { cloudPageUrl } from "@zotlit/device-grant/cloud.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { run } from "@zotlit/shared/machine";

import type { AccountApi } from "./api.ts";
import { makeAccountApi } from "./api.ts";
import { locateFile } from "./files.ts";
import { endSessionUrl, oauthClient } from "./oauth.ts";
import { makePdfTexts } from "./pdf-text.ts";
import type { BrowserOpenFailed, PageEnd } from "./ports.ts";
import { Browser, PendingStore } from "./ports.ts";
import { failedRead } from "./read-failure.ts";
import { makeRevocationQueue } from "./revocation-queue.ts";
import type { SessionEnd } from "./session-record.ts";
import { makeSession, outsideTokenLock } from "./session.ts";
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
    readonly nextSessionEnd: Effect.Effect<SessionEnd>;
    readonly signIn: Effect.Effect<void>;
    readonly continueSignIn: Effect.Effect<void>;
    readonly signInWithCode: Effect.Effect<void>;
    readonly cancelSignIn: Effect.Effect<void>;
    readonly openCodePage: Effect.Effect<void, BrowserOpenFailed>;
    openCloudPage(page: CloudPage): Effect.Effect<void, BrowserOpenFailed>;
    readonly pageClosed: Stream.Stream<void>;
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
      const newSessionEnds = yield* Queue.unbounded<SessionEnd>();
      const session = yield* makeSession({
        clientFor,
        ended: (end) =>
          Effect.option(
            machine.send(AccountEvent.SessionEndedByServer({ end })),
          ).pipe(
            Effect.andThen(FiberHandle.clear(retryWait)),
            Effect.andThen(Queue.offer(newSessionEnds, end)),
          ),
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

      const api = {
        me: session.readMe(requests.me).pipe(Effect.withSpan("Account.api.me")),
        files: {
          locate: Effect.fn("Account.api.files.locate")((key: string) =>
            locateFile(key, (id) => session.readMe(requests.file(id))),
          ),
        },
        zotero: {
          connection: session
            .readMe(requests.zoteroConnection)
            .pipe(Effect.withSpan("Account.api.zotero.connection")),
          checkKey: session
            .readMe(requests.zoteroKeyCheck)
            .pipe(Effect.withSpan("Account.api.zotero.checkKey")),
        },
        library: {
          state: session
            .readMe(requests.library.state)
            .pipe(Effect.withSpan("Account.api.library.state")),
          sync: session
            .readMe(requests.library.sync)
            .pipe(Effect.withSpan("Account.api.library.sync")),
        },
      };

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
        lock: session.lock,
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
        (end) => apply(AccountEvent.EndRestored({ end })),
      );
      if (restored === "usable")
        yield* Effect.forkScoped(outsideTokenLock(load));
      yield* revocationQueue.restore(config);
      yield* attempt.restore(restored !== "absent");

      const reload = Effect.gen(function* () {
        const checking = yield* apply(AccountEvent.YouCheckAgain());
        if (Option.isSome(checking)) yield* load;
      }).pipe(Effect.withSpan("Account.reload"));

      const signOut = Effect.gen(function* () {
        const left = yield* session.lock(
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
              hint: Option.flatMap(record, (stored) => stored.idToken),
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
        yield* browser.open(
          cloudPageUrl(
            Option.getOrElse(cloud, () => config),
            cloudPage,
          ),
        );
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
        nextSessionEnd: Queue.take(newSessionEnds),
        signIn: attempt.signIn,
        continueSignIn: attempt.continueSignIn,
        signInWithCode: outsideTokenLock(attempt.signInWithCode),
        cancelSignIn: outsideTokenLock(attempt.cancel),
        openCodePage: attempt.openCodePage,
        openCloudPage,
        pageClosed: browser.closedWithoutReturn,
        receiveCallback: Effect.fnUntraced(function* (params: CallbackParams) {
          return yield* outsideTokenLock(attempt.receiveCallback(params));
        }),
        receiveSignedOut,
        reload: outsideTokenLock(reload),
        signOut: outsideTokenLock(signOut),
        api: {
          me: outsideTokenLock(api.me),
          files: { locate: (key) => outsideTokenLock(api.files.locate(key)) },
          zotero: {
            connection: outsideTokenLock(api.zotero.connection),
            checkKey: outsideTokenLock(api.zotero.checkKey),
          },
          library: {
            state: outsideTokenLock(api.library.state),
            sync: outsideTokenLock(api.library.sync),
          },
          pdfText: makePdfTexts(requests.pdfText, (request) =>
            outsideTokenLock(session.readMe(request)),
          ),
        },
      });
    }),
  ).pipe(Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));
