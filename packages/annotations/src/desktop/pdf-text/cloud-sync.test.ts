import type { PdfTextSyncState } from "#obsidian/pdf-text/cloud-sync.ts";
import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { assert, describe, it, vi } from "@effect/vitest";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Latch,
  Layer,
  Option,
  PubSub,
  Queue,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import type {
  CloudPdfTextCalls,
  CloudTextProblem,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import {
  CloudPdfTexts,
  CloudTextRefused,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { PdfWithText } from "@zotlit/zotero-reads/contract/rpc.ts";

import { layerPdfTextSync } from "./cloud-sync.ts";

import { PdfTextSync } from "#obsidian/pdf-text/cloud-sync.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";

const browser = new EventTarget();
vi.stubGlobal("window", browser);
const networkReturns = Effect.sync(() =>
  browser.dispatchEvent(new Event("online")),
);

const LAB = { type: "group", id: 7 } as const;
const MINE = { type: "user", id: 42 } as const;

const pdfOf = (
  key: string,
  { md5 = `md5 of ${key}`, library = MINE }: Partial<PdfWithText> = {},
): PdfWithText => ({
  key,
  library,
  md5,
  textID: Number(key.at(-1)),
  pageCount: 2,
  textPages: 2,
});

const refusal = (problem: CloudTextProblem, retryAt?: number) =>
  CloudTextRefused.make({
    problem,
    ...(retryAt === undefined ? {} : { retryAt }),
  });

const isRefusal = Schema.is(CloudTextRefused);

const makeCloud = Effect.gen(function* () {
  const signedIn = yield* SubscriptionRef.make(true);
  const signInSeen = yield* Queue.unbounded<void>();
  const otherAccounts = new Map<
    string,
    { readonly sync: string | null; readonly texts: Map<string, string> }
  >();
  const cloud = {
    account: "account A",
    calls: [] as string[],
    sync: null as string | null,
    syncs: 0,
    texts: new Map<string, string>(),
    libraryCopy: new Set<string>() as Set<string> | null,
    nextLibraryCopy: new Set<string>(),
    copyTakes: "0 seconds" as Duration.Input,
    copyFails: false,
    copyRun: null as { readonly endsAt: number } | null,
    nextRefusals: {} as Partial<Record<string, CloudTextRefused[]>>,
    tooLong: new Set<string>(),
    uploads: yield* Latch.make(true),
    signInSeen,
    signInTo: (account: string) =>
      Effect.gen(function* () {
        yield* Queue.clear(signInSeen);
        yield* SubscriptionRef.set(signedIn, false);
        yield* Queue.take(signInSeen);
        const { sync, texts } = cloud;
        otherAccounts.set(cloud.account, { sync, texts });
        Object.assign(
          cloud,
          { account, sync: null, texts: new Map() },
          otherAccounts.get(account),
        );
        yield* SubscriptionRef.set(signedIn, true);
        yield* Queue.take(signInSeen);
      }),
  };
  const statusAt = (now: number) => {
    if (cloud.copyRun !== null) {
      if (now < cloud.copyRun.endsAt) return "syncing";
      if (cloud.copyFails) return "failed";
      cloud.libraryCopy = new Set(cloud.nextLibraryCopy);
      cloud.copyRun = null;
    }
    return cloud.libraryCopy === null ? "none" : "ready";
  };
  const call = <A>(
    name: string,
    answer: (
      status: ReturnType<typeof statusAt>,
      now: number,
    ) => A | CloudTextRefused,
  ) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      cloud.calls.push(name);
      const given =
        cloud.nextRefusals[name.split(" ")[0]!]?.shift() ??
        answer(statusAt(now), now);
      return isRefusal(given) ? Effect.fail(given) : Effect.succeed(given);
    });
  const calls: CloudPdfTextCalls = {
    signedIn: SubscriptionRef.get(signedIn),
    signedInChanges: SubscriptionRef.changes(signedIn).pipe(
      Stream.tap(() => Queue.offer(signInSeen, undefined)),
    ),
    accountId: Effect.suspend(() => {
      const refused = cloud.nextRefusals["account"]?.shift();
      return refused ? Effect.fail(refused) : Effect.succeed(cloud.account);
    }),
    runningSyncId: call("running", () => cloud.sync),
    startOrJoin: call("start", (status) =>
      status === "none"
        ? refusal("not-in-copy")
        : (cloud.sync ??= `sync ${++cloud.syncs}`),
    ),
    removeTexts: Effect.asVoid(
      call("remove", () => {
        cloud.sync = null;
        cloud.texts.clear();
        return true;
      }),
    ),
    check: ({ syncId }, pdfs) =>
      call(`check ${pdfs.map(({ key }) => key).join(" ")}`, (status) => {
        if (syncId !== cloud.sync) return refusal("sync-ended");
        if (status === "syncing") return refusal("busy");
        if (status === "failed") return refusal("not-in-copy");
        const unheld = pdfs.filter(
          ({ library, key, md5 }) =>
            cloud.texts.get(`${library.type} ${key}`) !== md5,
        );
        const inCopy = ({ key }: { readonly key: string }) =>
          cloud.libraryCopy?.has(key) === true;
        return {
          missing: unheld.filter((pdf) => inCopy(pdf)),
          notInCopy: unheld.filter((pdf) => !inCopy(pdf)),
        };
      }),
    upload: ({ syncId }, { md5, pdfs }) =>
      Effect.andThen(
        call(`upload ${pdfs.map(({ key }) => key).join(" ")}`, () => true),
        Effect.andThen(
          cloud.uploads.await,
          Effect.suspend(() => {
            if (syncId !== cloud.sync)
              return Effect.fail(refusal("sync-ended"));
            if (cloud.tooLong.has(md5)) return Effect.fail(refusal("not-kept"));
            for (const { library, key } of pdfs)
              cloud.texts.set(`${library.type} ${key}`, md5);
            return Effect.void;
          }),
        ),
      ),
    zoteroConnected: Effect.never,
    searchPages: () => Effect.never,
    libraryCopy: call("libraryCopy", (status) => status),
    copyLibrary: call("copyLibrary", (_status, now) => {
      cloud.copyRun = {
        endsAt: now + Duration.toMillis(cloud.copyTakes),
      };
      return statusAt(now);
    }),
  };
  return Object.assign(cloud, { service: calls });
});
type Cloud = Effect.Success<typeof makeCloud>;

const makeComputer = Effect.fnUntraced(function* (
  cloud: Cloud,
  pdfs: readonly PdfWithText[],
) {
  const scope = yield* Scope.Scope;
  const storage = new MemoryDeviceStorage();
  const reading = yield* SubscriptionRef.make<PdfTextState | null>(null);
  const userReturns = yield* PubSub.unbounded<void>();
  const computer = { pdfs: [...pdfs] };
  for (const { key } of pdfs) {
    cloud.libraryCopy?.add(key);
    cloud.nextLibraryCopy.add(key);
  }
  const reads = stubService<ZoteroReadsApi>("reads", {
    PdfsWithText: (() =>
      Effect.sync(() => [...computer.pdfs])) as ZoteroReadsApi["PdfsWithText"],
    PdfRecordParts: (() =>
      Effect.succeed([new Uint8Array(1)])) as ZoteroReadsApi["PdfRecordParts"],
  });
  const layer = layerPdfTextSync.pipe(
    Layer.provide([
      Layer.succeed(CloudPdfTexts, Option.some(cloud.service)),
      Layer.succeed(
        ZoteroReads,
        stubService<ZoteroReads["Service"]>("ZoteroReads", { reads }),
      ),
      Layer.succeed(
        PdfTextReading,
        stubService<PdfTextReading["Service"]>("PdfTextReading", {
          changes: SubscriptionRef.changes(reading),
        }),
      ),
      Layer.succeed(
        LibrarySource,
        stubService<LibrarySource["Service"]>("LibrarySource", {
          userReturns: Stream.fromPubSub(userReturns),
        }),
      ),
      layerDeviceStorageFrom(storage),
      layerBuiltGraph,
    ]),
  );
  const run = Effect.gen(function* () {
    const running = yield* Scope.fork(scope);
    const context = yield* Layer.buildWithScope(layer, running);
    return { running, sync: Context.get(context, PdfTextSync) };
  });
  let now = yield* run;
  const until = (
    wanted: PdfTextSyncState["_tag"],
    reason?: Extract<PdfTextSyncState, { _tag: "Waiting" }>["for"],
  ) =>
    now.sync.changes.pipe(
      Stream.filter(
        (state) =>
          state._tag === wanted &&
          (reason === undefined ||
            (state._tag === "Waiting" && state.for === reason)),
      ),
      Stream.runHead,
      Effect.map((state) => Option.getOrThrow(state)),
    );
  return Object.assign(computer, {
    until,
    state: Effect.suspend(() => now.sync.state),
    turnOn: Effect.suspend(() => now.sync.turnOn),
    turnOff: Effect.suspend(() => now.sync.turnOffAndDeleteTexts),
    userReturns: PubSub.publish(userReturns, undefined),
    readAnotherPdf: (pdf: PdfWithText) =>
      Effect.suspend(() => {
        computer.pdfs.unshift(pdf);
        return SubscriptionRef.set(reading, null);
      }),
    restart: Effect.gen(function* () {
      yield* Scope.close(now.running, Exit.void);
      now = yield* run;
    }),
  });
});

const uploadsOf = ({ calls }: Cloud) =>
  calls.filter((call) => call.startsWith("upload"));

const countOf = ({ calls }: Cloud, name: string) =>
  calls.filter((call) => call === name).length;

const makeCloudWithNoCopy = Effect.fnUntraced(function* (
  copyTakes: Duration.Input,
) {
  const cloud = yield* makeCloud;
  return Object.assign(cloud, { libraryCopy: null, copyTakes });
});

describe("the sync of PDF text to ZotLit Cloud", () => {
  it.effect("makes no request before a person turns it on", () =>
    Effect.gen(function* () {
      const cloud = yield* makeCloud;
      const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);

      yield* Queue.take(cloud.signInSeen);
      yield* TestClock.adjust("2 hours");

      const state = yield* computer.state;
      assert.deepStrictEqual(cloud.calls, []);
      assert.deepStrictEqual(state, { _tag: "Off", because: null });
    }),
  );

  it.effect(
    "sends each text one time in the given order, one for two copies of a file, goes on past one that is too long, and counts what stays out",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [
          pdfOf("NEW1"),
          pdfOf("LONG2"),
          pdfOf("COPY3", { md5: "same" }),
          pdfOf("ONLYHERE4"),
          pdfOf("COPY5", { md5: "same", library: LAB }),
          pdfOf("UNSYNCED6", { library: null }),
        ]);
        cloud.libraryCopy!.delete("ONLYHERE4");
        cloud.tooLong.add("md5 of LONG2");
        yield* computer.turnOn;

        const ready = yield* computer.until("Ready");

        assert.deepStrictEqual(uploadsOf(cloud), [
          "upload NEW1",
          "upload LONG2",
          "upload COPY3 COPY5",
        ]);
        assert.deepStrictEqual(ready, {
          _tag: "Ready",
          inCloud: 3,
          notInCopy: 2,
          notKept: 1,
        });

        yield* TestClock.adjust("31 minutes");
        assert.include(cloud.calls, "copyLibrary");
        assert.deepStrictEqual(uploadsOf(cloud).slice(3), ["upload ONLYHERE4"]);
      }),
  );

  it.effect(
    "goes on after a restart with the texts that are missing, and sends a text that ZotLit reads later",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [
          pdfOf("PDF1"),
          pdfOf("PDF2"),
        ]);
        yield* computer.turnOn;
        yield* computer.until("Ready");
        cloud.texts.delete("user PDF2");

        yield* computer.restart;
        yield* computer.until("Ready");
        cloud.libraryCopy!.add("PDF3");
        yield* computer.readAnotherPdf(pdfOf("PDF3"));
        yield* TestClock.adjust("1 minute");
        const state = yield* computer.state;

        assert.deepStrictEqual(state, {
          _tag: "Ready",
          inCloud: 3,
          notInCopy: 0,
          notKept: 0,
        });
        assert.deepStrictEqual(uploadsOf(cloud), [
          "upload PDF1",
          "upload PDF2",
          "upload PDF2",
          "upload PDF3",
        ]);
        assert.strictEqual(cloud.syncs, 1);
      }),
  );

  it.effect(
    "asks for a new copy of the library each 30 minutes for a PDF that the copy does not have, also while ZotLit reads one PDF after another",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("REPLACED")]);
        cloud.libraryCopy!.delete("REPLACED");
        yield* computer.turnOn;
        yield* computer.until("Ready");

        for (let minute = 1; minute <= 40; minute++) {
          cloud.libraryCopy!.add(`READ${minute}`);
          yield* computer.readAnotherPdf(pdfOf(`READ${minute}`));
          yield* TestClock.adjust("1 minute");
        }

        assert.include(uploadsOf(cloud), "upload REPLACED");
        assert.strictEqual(countOf(cloud, "copyLibrary"), 1);
      }),
  );

  it.effect(
    "stops an upload at once when a person turns it off, deletes the texts, and sends nothing after that",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [
          pdfOf("PDF1"),
          pdfOf("PDF2"),
        ]);
        yield* cloud.uploads.close;
        yield* computer.turnOn;
        yield* computer.until("Uploading");

        yield* computer.turnOff;
        const off = yield* computer.until("Off");
        yield* cloud.uploads.open;
        yield* TestClock.adjust("2 hours");

        assert.deepStrictEqual(off, { _tag: "Off", because: "deleted" });
        assert.deepStrictEqual(cloud.calls.slice(-2), [
          "upload PDF1",
          "remove",
        ]);
        assert.strictEqual(cloud.texts.size, 0);
      }),
  );

  it.effect(
    "stays on with a failed deletion, sends nothing more, and deletes the texts after a restart",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Ready");
        cloud.nextRefusals["remove"] = [refusal("offline")];

        yield* computer.turnOff;
        const failed = yield* computer.until("PurgeFailed");
        yield* computer.restart;
        yield* computer.until("Off");

        assert.deepStrictEqual(failed, {
          _tag: "PurgeFailed",
          problem: "offline",
        });
        assert.strictEqual(uploadsOf(cloud).length, 1);
        assert.strictEqual(cloud.sync, null);
      }),
  );

  it.effect(
    "keeps a failed deletion open while another account is signed in, leaves the texts of that account alone, and deletes its own when its account is back",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Ready");
        cloud.nextRefusals["remove"] = [refusal("offline")];
        yield* computer.turnOff;
        yield* computer.until("PurgeFailed");

        yield* cloud.signInTo("account B");
        cloud.sync = "sync of account B";
        yield* computer.until("Purging");
        yield* TestClock.adjust("2 minutes");
        const afterSignIn = yield* computer.state;
        yield* computer.turnOff;
        yield* TestClock.adjust("2 minutes");
        const afterTurnOff = yield* computer.state;
        const syncOfOther = cloud.sync;
        yield* cloud.signInTo("account A");
        const back = yield* computer.until("Off");

        const failed = { _tag: "PurgeFailed", problem: "signed-out" };
        assert.deepStrictEqual([afterSignIn, afterTurnOff], [failed, failed]);
        assert.strictEqual(syncOfOther, "sync of account B");
        assert.deepStrictEqual(back, { _tag: "Off", because: "deleted" });
        assert.strictEqual(cloud.texts.size, 0);
      }),
  );

  it.effect(
    "is off and asks nothing while another account is signed in, and goes on when its account is back",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Ready");
        const before = cloud.calls.length;

        yield* cloud.signInTo("account B");
        const other = yield* computer.until("Off");
        yield* TestClock.adjust("2 hours");
        assert.deepStrictEqual(other, { _tag: "Off", because: null });
        assert.deepStrictEqual(cloud.calls.slice(before), []);

        yield* cloud.signInTo("account A");
        yield* computer.until("Waiting");
        yield* TestClock.adjust("1 minute");
        const back = yield* computer.state;
        assert.strictEqual(back._tag, "Ready");
      }),
  );

  it.effect(
    "sends nothing to another account that signs in while the sync still starts, and goes on when its account is back",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["start"] = [refusal("busy")];
        yield* computer.turnOn;
        yield* computer.until("Waiting", "library");

        yield* cloud.signInTo("account B");
        yield* TestClock.adjust("2 hours");
        const other = yield* computer.state;
        assert.deepStrictEqual(other, { _tag: "Off", because: null });
        assert.deepStrictEqual(cloud.calls, ["start"]);

        yield* cloud.signInTo("account A");
        yield* computer.until("Ready");
        assert.strictEqual(cloud.texts.size, 1);
      }),
  );

  it.effect(
    "leaves the texts of another account alone when the deletion was chosen before the sync started, and deletes its own when its account is back",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["start"] = [refusal("busy")];
        cloud.nextRefusals["remove"] = [refusal("offline")];
        yield* computer.turnOn;
        yield* computer.until("Waiting", "library");
        yield* computer.turnOff;
        yield* computer.until("PurgeFailed");

        yield* cloud.signInTo("account B");
        cloud.sync = "sync of account B";
        cloud.texts.set("user PDF1", "md5 of PDF1");
        yield* TestClock.adjust("2 minutes");
        const other = yield* computer.state;
        assert.deepStrictEqual(other, {
          _tag: "PurgeFailed",
          problem: "signed-out",
        });
        assert.strictEqual(cloud.texts.size, 1);

        yield* cloud.signInTo("account A");
        const back = yield* computer.until("Off");
        assert.deepStrictEqual(back, { _tag: "Off", because: "deleted" });
      }),
  );

  it.effect(
    "forgets a press at sign-out when ZotLit could not yet ask which account is signed in",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["account"] = [refusal("offline")];
        yield* computer.turnOn;
        yield* computer.until("Failed");

        yield* cloud.signInTo("account B");
        yield* TestClock.adjust("2 hours");

        const state = yield* computer.state;
        assert.deepStrictEqual(state, { _tag: "Off", because: null });
        assert.deepStrictEqual(cloud.calls, []);
      }),
  );

  it.effect(
    "deletes the texts and starts nothing when a person turns it on and off before ZotLit could ask which account is signed in",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["account"] = [refusal("offline")];
        yield* computer.turnOn;
        yield* computer.until("Failed");

        yield* computer.turnOff;
        const off = yield* computer.until("Off");

        assert.deepStrictEqual(off, { _tag: "Off", because: "deleted" });
        assert.deepStrictEqual(cloud.calls, ["remove"]);
      }),
  );

  it.effect(
    "leaves the texts of a newer sync alone when it tries a failed deletion again",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Ready");
        cloud.nextRefusals["remove"] = [refusal("offline")];
        yield* computer.turnOff;
        yield* computer.until("PurgeFailed");
        cloud.sync = "sync of another computer";

        yield* TestClock.adjust("2 minutes");

        const { _tag } = yield* computer.state;
        assert.strictEqual(_tag, "Off");
        assert.strictEqual(cloud.sync, "sync of another computer");
      }),
  );

  it.effect(
    "turns itself off when another computer turned it off, and stays off when that computer starts again",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const pdfs = [pdfOf("PDF1")];
        const [here, there] = [
          yield* makeComputer(cloud, pdfs),
          yield* makeComputer(cloud, pdfs),
        ];
        yield* here.turnOn;
        yield* here.until("Ready");
        yield* there.turnOn;
        yield* there.until("Ready");
        yield* there.turnOff;
        yield* there.until("Off");
        yield* there.turnOn;
        yield* there.until("Ready");

        yield* TestClock.adjust("31 minutes");
        const ended = yield* here.state;
        yield* Queue.takeAll(cloud.signInSeen);
        yield* here.restart;
        yield* Queue.take(cloud.signInSeen);
        yield* TestClock.adjust("2 hours");

        assert.deepStrictEqual(ended, { _tag: "Off", because: "sync-ended" });
        const { _tag } = yield* here.state;
        assert.strictEqual(_tag, "Off");
        assert.strictEqual(uploadsOf(cloud).length, 2);
      }),
  );

  it.effect(
    "is off again when ZotLit Cloud refuses to start it, and starts nothing by itself after the person gets a plan",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["start"] = [refusal("no-plan")];
        yield* computer.turnOn;

        const off = yield* computer.until("Off");
        yield* TestClock.adjust("2 hours");

        assert.deepStrictEqual(off, { _tag: "Off", because: "no-plan" });
        assert.deepStrictEqual(cloud.calls, ["start"]);
      }),
  );

  it.effect(
    "stays on when ZotLit Cloud refuses the version of the text, and sends it when ZotLit Cloud takes it",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["check"] = [refusal("version")];
        yield* computer.turnOn;

        const failed = yield* computer.until("Failed");
        yield* TestClock.adjust("31 minutes");

        assert.deepStrictEqual(failed, { _tag: "Failed", problem: "version" });
        assert.deepStrictEqual(uploadsOf(cloud), ["upload PDF1"]);
      }),
  );

  it.effect.each(["offline", "unavailable"] as const)(
    "sends the texts soon after the network returns when the last try was %s",
    (problem) =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["check"] = [refusal(problem)];
        yield* computer.turnOn;
        yield* computer.until("Failed");

        yield* TestClock.adjust("3 seconds");
        yield* networkReturns;
        yield* TestClock.adjust("1 second");

        assert.deepStrictEqual(uploadsOf(cloud), ["upload PDF1"]);
      }),
  );

  it.effect.each(["no-plan", "no-zotero", "library-too-large"] as const)(
    "sends the texts soon after the person removes the cause of %s and comes back to Obsidian",
    (problem) =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["check"] = [refusal(problem)];
        yield* computer.turnOn;
        yield* computer.until("Failed");

        yield* TestClock.adjust("2 minutes");
        yield* computer.userReturns;
        yield* TestClock.adjust("1 second");

        assert.deepStrictEqual(uploadsOf(cloud), ["upload PDF1"]);
      }),
  );

  it.effect(
    "asks ZotLit Cloud one time when the person comes back twice within 10 seconds",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        cloud.nextRefusals["check"] = Array.from({ length: 9 }, () =>
          refusal("no-plan"),
        );
        yield* computer.turnOn;
        yield* computer.until("Failed");
        yield* TestClock.adjust("2 minutes");
        const before = countOf(cloud, "check PDF1");

        yield* computer.userReturns;
        yield* TestClock.adjust("9 seconds");
        yield* computer.userReturns;
        yield* TestClock.adjust("2 minutes");

        assert.strictEqual(countOf(cloud, "check PDF1") - before, 1);
      }),
  );

  it.effect(
    "waits until the time that a limit of ZotLit Cloud gives, and says no failure",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, [
          pdfOf("PDF1"),
          pdfOf("PDF2"),
        ]);
        const now = yield* Clock.currentTimeMillis;
        cloud.nextRefusals["upload"] = [refusal("too-many", now + 581_000)];
        yield* computer.turnOn;
        yield* computer.until("Uploading");

        yield* TestClock.adjust("580 seconds");
        const waiting = yield* computer.state;
        const before = cloud.calls.length;
        yield* TestClock.adjust("2 seconds");

        assert.strictEqual(waiting._tag, "Uploading");
        assert.strictEqual(before, 3);
        assert.strictEqual(cloud.texts.size, 2);
      }),
  );

  it.effect(
    "asks for the copy of the Zotero library when ZotLit Cloud has none, then sends the texts soon after the copy is ready",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloudWithNoCopy("4 seconds");
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;

        yield* computer.until("Waiting", "library");
        yield* TestClock.adjust("6 seconds");

        assert.deepStrictEqual(
          cloud.calls.filter((call) => call !== "libraryCopy"),
          ["start", "copyLibrary", "start", "check PDF1", "upload PDF1"],
        );
      }),
  );

  it.effect(
    "asks about a long copy at most 12 times a minute, starts it one time, and sends the texts within 6 seconds of its end",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloudWithNoCopy("10 minutes");
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Waiting", "library");

        yield* TestClock.adjust("1 minute");
        const before = cloud.calls.length;
        yield* TestClock.adjust("8 minutes");
        assert.isAtMost(cloud.calls.length - before, 8 * 12);

        yield* TestClock.adjust("66 seconds");
        assert.strictEqual(countOf(cloud, "copyLibrary"), 1);
        assert.deepStrictEqual(uploadsOf(cloud), ["upload PDF1"]);
      }),
  );

  it.effect(
    "waits longer each time before it asks for a copy that keeps failing, and sends the texts after a copy works",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloudWithNoCopy("1 second");
        cloud.copyFails = true;
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Waiting", "library");

        yield* TestClock.adjust("10 minutes");
        assert.isAtMost(countOf(cloud, "copyLibrary"), 6);

        cloud.copyFails = false;
        yield* TestClock.adjust("6 minutes");
        assert.deepStrictEqual(uploadsOf(cloud), ["upload PDF1"]);
      }),
  );

  it.effect(
    "waits longer each time before it asks for a new copy when ZotLit Cloud refuses a PDF as not in a copy that is ready, and sends the texts after that ends",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        cloud.copyTakes = "1 second";
        cloud.nextRefusals["check"] = Array.from({ length: 1000 }, () =>
          refusal("not-in-copy"),
        );
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Waiting", "library");

        yield* TestClock.adjust("10 minutes");
        assert.isAtMost(countOf(cloud, "copyLibrary"), 6);

        cloud.nextRefusals["check"] = [];
        yield* TestClock.adjust("6 minutes");
        assert.deepStrictEqual(uploadsOf(cloud), ["upload PDF1"]);
      }),
  );

  it.effect(
    "waits 15 seconds after it could not read the state of the copy, then goes on",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloudWithNoCopy("4 seconds");
        cloud.nextRefusals["libraryCopy"] = [refusal("offline")];
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Waiting", "library");

        yield* TestClock.adjust("16 seconds");
        const waiting = yield* computer.state;
        const sentEarly = uploadsOf(cloud);
        yield* TestClock.adjust("2 seconds");

        assert.deepStrictEqual(waiting, { _tag: "Waiting", for: "library" });
        assert.deepStrictEqual(sentEarly, []);
        assert.deepStrictEqual(uploadsOf(cloud), ["upload PDF1"]);
      }),
  );

  it.effect(
    "asks nothing about the copy before the time that ZotLit Cloud gives, also when the network returns",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloudWithNoCopy("4 seconds");
        const now = yield* Clock.currentTimeMillis;
        cloud.nextRefusals["libraryCopy"] = [
          refusal("unavailable", now + 60_000),
        ];
        const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
        yield* computer.turnOn;
        yield* computer.until("Waiting", "library");

        yield* TestClock.adjust("30 seconds");
        yield* networkReturns;
        yield* TestClock.adjust("29 seconds");
        const early = [...cloud.calls];
        yield* TestClock.adjust("2 seconds");

        assert.deepStrictEqual(early, ["start", "copyLibrary", "libraryCopy"]);
        assert.deepStrictEqual(uploadsOf(cloud), ["upload PDF1"]);
      }),
  );

  it.effect("stops asking about the copy when a person turns it off", () =>
    Effect.gen(function* () {
      const cloud = yield* makeCloudWithNoCopy("1 day");
      const computer = yield* makeComputer(cloud, [pdfOf("PDF1")]);
      yield* computer.turnOn;
      yield* computer.until("Waiting", "library");
      yield* TestClock.adjust("1 minute");
      const before = cloud.calls.length;

      yield* computer.turnOff;
      yield* computer.until("Off");
      yield* TestClock.adjust("1 hour");

      assert.deepStrictEqual(cloud.calls.slice(before), ["remove"]);
    }),
  );

  it.effect(
    "waits for a text while ZotLit reads no PDF, and asks ZotLit Cloud nothing about PDFs",
    () =>
      Effect.gen(function* () {
        const cloud = yield* makeCloud;
        const computer = yield* makeComputer(cloud, []);
        yield* computer.turnOn;
        yield* computer.until("Waiting", "texts");
        yield* TestClock.adjust("2 hours");

        assert.deepStrictEqual(cloud.calls, ["start"]);
      }),
  );
});
