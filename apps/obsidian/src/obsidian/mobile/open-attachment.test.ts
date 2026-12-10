import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
// @vitest-environment happy-dom
import type { App, PluginManifest } from "obsidian";
import { afterEach, vi } from "vitest";

import { AccountApiFailed } from "@zotlit/account/core/api.ts";
import type { FileLocation } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { PRICING_URL } from "@zotlit/cloud-contract";
import { formatAnnotationSubpath } from "@zotlit/db";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { Md5 } from "@zotlit/plugin-services/worker/attachment-file/source.ts";

import type { OpenRefusal } from "./open-attachment.ts";
import { layerMobileTargetOpener, refusalNotice } from "./open-attachment.ts";

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type DocumentSource = Parameters<ReaderApi["openSource"]>[0];

const MD5 = Schema.decodeSync(Md5)("0123456789abcdef0123456789abcdef");
const PDF = new TextEncoder().encode("%PDF-1.7 a small file");
const WEB = "https://www.zotero.org/sandbox_reader/items/ABCD2345";

const ANNOTATION: OpenTarget = {
  kind: "annotation",
  attachmentKey: "ABCD2345",
  annotationKey: "FDRFQ7C2",
  pageIndex: 1,
  pageLabel: "2",
};

const located: FileLocation = {
  kind: "located",
  file: {
    url: "https://r2.test/raw/ABCD2345",
    expiresAt: Number.MAX_SAFE_INTEGER,
    size: PDF.byteLength,
    md5: MD5,
    name: "Lovelace 2020.pdf",
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const titleAndLabels = (refusal: OpenRefusal) => {
  const notice = refusalNotice(refusal, {
    web: WEB,
    signIn: () => {},
    open: () => {},
  });
  return [notice.title, ...(notice.actions ?? []).map(({ label }) => label)];
};

it.each<[OpenRefusal, string[]]>([
  [
    { kind: "group-library" },
    [m.notice_open_mobile_group_library(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "not-in-source" },
    [m.notice_open_mobile_not_in_cloud(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "several-files" },
    [m.notice_open_mobile_several_files(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "no-cloud" },
    [m.notice_open_mobile_unsupported(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "plan-required" },
    [m.notice_open_mobile_plan_required(), m.notice_open_mobile_plans_action()],
  ],
  [
    { kind: "signed-out" },
    [m.notice_open_mobile_signed_out(), m.settings_account_sign_in_action()],
  ],
  [{ kind: "offline" }, [m.notice_open_mobile_offline()]],
  [
    { kind: "reader", status: "install" },
    [
      m.notice_open_mobile_reader_install(),
      m.settings_reader_status_install_action(),
    ],
  ],
  [
    { kind: "reader", status: "turn-on" },
    [
      m.notice_open_mobile_reader_turn_on(),
      m.settings_reader_status_turn_on_action(),
    ],
  ],
  [
    { kind: "reader", status: "update-reader" },
    [
      m.notice_open_mobile_reader_update({ plugin: "ZotLit Reader" }),
      m.settings_reader_status_update_action(),
    ],
  ],
  [
    { kind: "reader", status: "update-zotlit" },
    [
      m.notice_open_mobile_reader_update({ plugin: "ZotLit" }),
      m.settings_reader_status_update_action(),
    ],
  ],
])("gives the refusal %j its own notice", (refusal, expected) => {
  expect(titleAndLabels(refusal)).toEqual(expected);
});

it("offers zotero.org only where the library has a page for the attachment", () => {
  const notice = refusalNotice(
    { kind: "not-in-source" },
    { web: null, signIn: () => {}, open: () => {} },
  );
  expect(notice.actions).toEqual([]);
});

it("sends each action of a notice where it names", () => {
  const opened: string[] = [];
  let signIns = 0;
  const actions = {
    web: WEB,
    signIn: () => {
      signIns++;
    },
    open: (url: string) => {
      opened.push(url);
    },
  };
  for (const refusal of [
    { kind: "not-in-source" },
    { kind: "plan-required" },
    { kind: "signed-out" },
    { kind: "reader", status: "install" },
  ] as const)
    refusalNotice(refusal, actions).actions?.[0]?.run();
  expect({ opened, signIns }).toEqual({
    opened: [WEB, PRICING_URL, showPluginPage("zotlit-reader")],
    signIns: 1,
  });
});

interface Stand {
  readonly reader?: ReaderConnectionState["status"] | "incompatible-reader";
  readonly installed?: boolean;
  readonly plan?: AccountPlanState;
  readonly cloud?: boolean;
  readonly locate?: (
    key: string,
  ) => Effect.Effect<FileLocation, AccountApiFailed>;
  readonly shows?: boolean;
  readonly read?: readonly [offset: number, length: number];
}

function openWith(target: OpenTarget, stand: Stand = {}) {
  const notifier = testNotifier();
  const opened: { source: DocumentSource; options: unknown }[] = [];
  const locates: string[] = [];
  const api = stubService<ReaderApi>("ReaderApi", {
    openSource: async (source, options) => {
      opened.push({ source, options });
      return stand.shows === false
        ? null
        : stubService<
            NonNullable<Awaited<ReturnType<ReaderApi["openSource"]>>>
          >("PdfReader", {});
    },
  });
  const reader = stand.reader ?? "connected";
  const state: ReaderConnectionState =
    reader === "connected"
      ? { status: "connected", api }
      : reader === "absent"
        ? { status: "absent" }
        : {
            status: "incompatible",
            reason: { supported: [1], readerVersion: "0.9.0" },
          };
  const locate = stand.locate ?? (() => Effect.succeed(located));
  const layer = layerMobileTargetOpener.pipe(
    Layer.provide([
      notifier.layer,
      Layer.succeed(
        LibrarySource,
        stubService<LibrarySource["Service"]>("LibrarySource", {
          reads: stubService<LibrarySource["Service"]["reads"]>("ZoteroReads", {
            SourceIdentity: (() =>
              Effect.succeed({
                kind: "web-api",
                id: "web-api:7654321",
                userID: 7654321,
                username: "Sandbox Reader",
              })) as LibrarySource["Service"]["reads"]["SourceIdentity"],
          }),
        }),
      ),
      Layer.succeed(
        ReaderConnection,
        ReaderConnection.of({
          current: Effect.succeed(state),
          changes: Stream.never,
        }),
      ),
      Layer.succeed(
        AccountPlan,
        AccountPlan.of(
          Option.some({ current: Effect.succeed(stand.plan ?? "active") }),
        ),
      ),
      Layer.succeed(
        AccountEntry,
        AccountEntry.of(
          Option.some({ changes: Stream.never, activate: () => Effect.void }),
        ),
      ),
      Layer.succeed(
        CloudFiles,
        CloudFiles.of(
          stand.cloud === false
            ? Option.none()
            : Option.some({
                locate: (key) => {
                  locates.push(key);
                  return locate(key);
                },
              }),
        ),
      ),
      Layer.succeed(
        ObsidianApp,
        stubService<App>("App", {
          plugins: stubService<App["plugins"]>("Plugins", {
            manifests: stand.installed
              ? {
                  "zotlit-reader": stubService<PluginManifest>(
                    "PluginManifest",
                    {},
                  ),
                }
              : {},
          }),
        }),
      ),
    ]),
  );
  return Effect.gen(function* () {
    const outcome = yield* (yield* TargetOpener).open(target, false);
    const [shown] = opened;
    const bytes =
      stand.read && shown?.source.kind === "ranged"
        ? yield* Effect.promise(() =>
            shown.source.kind === "ranged" && stand.read
              ? shown.source.read(...stand.read, new AbortController().signal)
              : Promise.resolve(new Uint8Array()),
          )
        : null;
    return {
      outcome,
      notices: notifier.notices.flatMap(({ messages: [message] }) =>
        typeof message === "string" ? [] : [noticeContentOf(message)],
      ),
      titles: notifier.notices.map(({ messages: [message] }) =>
        typeof message === "string" ? message : message?.title,
      ),
      opened,
      locates,
      bytes,
    };
  }).pipe(Effect.provide(layer));
}

it.effect(
  "opens the file that ZotLit Cloud holds in the ZotLit Reader as a ranged source at the page of the annotation, and reads it by range",
  () =>
    Effect.gen(function* () {
      const fetches: { url: string; range: string | null }[] = [];
      vi.stubGlobal(
        "fetch",
        async (input: Request | string, init?: RequestInit) => {
          const request = new Request(input, init);
          fetches.push({
            url: request.url,
            range: request.headers.get("range"),
          });
          return new Response(PDF.slice(0, 4), {
            status: 206,
            headers: { "content-range": `bytes 0-3/${PDF.byteLength}` },
          });
        },
      );

      const { outcome, titles, opened, locates, bytes } = yield* openWith(
        ANNOTATION,
        { read: [0, 4] },
      );
      const [shown] = opened;
      if (shown?.source.kind !== "ranged" || bytes === null)
        return expect.fail("the Reader got no ranged source");

      expect({
        outcome,
        titles,
        locates,
        source: {
          kind: shown.source.kind,
          key: shown.source.key,
          name: shown.source.name,
          size: shown.source.size,
        },
        options: shown.options,
        bytes: [...bytes],
        fetches,
      }).toEqual({
        outcome: { kind: "reader" },
        titles: [],
        locates: ["ABCD2345"],
        source: {
          kind: "ranged",
          key: "ABCD2345",
          name: "Lovelace 2020.pdf",
          size: PDF.byteLength,
        },
        options: {
          pane: false,
          subpath: formatAnnotationSubpath({ page: 2, annotation: "FDRFQ7C2" }),
        },
        bytes: Array.from(PDF.slice(0, 4)),
        fetches: [{ url: "https://r2.test/raw/ABCD2345", range: "bytes=0-3" }],
      });
    }),
);

it.effect(
  "refuses with no request to ZotLit Cloud a build with no ZotLit Cloud before any other check, then an attachment of a group library, then a signed-out account",
  () =>
    Effect.gen(function* () {
      const group = {
        kind: "attachment",
        attachmentKey: "ABCD2345g7",
      } as const;
      const cases = {
        noCloud: yield* openWith(ANNOTATION, { cloud: false }),
        noCloudNoReader: yield* openWith(ANNOTATION, {
          cloud: false,
          reader: "absent",
        }),
        noCloudGroup: yield* openWith(group, { cloud: false }),
        group: yield* openWith(group, { plan: "signed-out", reader: "absent" }),
        signedOut: yield* openWith(ANNOTATION, {
          plan: "signed-out",
          reader: "absent",
        }),
      };

      expect(
        Object.fromEntries(
          Object.entries(cases).map(
            ([name, { titles, locates, opened, outcome, notices }]) => [
              name,
              {
                titles,
                actions: notices[0]?.actions?.length ?? 0,
                locates: locates.length,
                opened: opened.length,
                outcome,
              },
            ],
          ),
        ),
      ).toEqual({
        noCloud: {
          titles: [m.notice_open_mobile_unsupported()],
          actions: 1,
          locates: 0,
          opened: 0,
          outcome: { kind: "failed" },
        },
        noCloudNoReader: {
          titles: [m.notice_open_mobile_unsupported()],
          actions: 1,
          locates: 0,
          opened: 0,
          outcome: { kind: "failed" },
        },
        noCloudGroup: {
          titles: [m.notice_open_mobile_unsupported()],
          actions: 1,
          locates: 0,
          opened: 0,
          outcome: { kind: "failed" },
        },
        group: {
          titles: [m.notice_open_mobile_group_library()],
          actions: 1,
          locates: 0,
          opened: 0,
          outcome: { kind: "failed" },
        },
        signedOut: {
          titles: [m.notice_open_mobile_signed_out()],
          actions: 1,
          locates: 0,
          opened: 0,
          outcome: { kind: "failed" },
        },
      });
    }),
);

it.effect(
  "names a missing, off or too old ZotLit Reader only after ZotLit Cloud answers that it holds the file",
  () =>
    Effect.gen(function* () {
      const cases = {
        install: yield* openWith(ANNOTATION, { reader: "absent" }),
        turnOn: yield* openWith(ANNOTATION, {
          reader: "absent",
          installed: true,
        }),
        update: yield* openWith(ANNOTATION, { reader: "incompatible" }),
        notInCloud: yield* openWith(ANNOTATION, {
          reader: "absent",
          locate: () =>
            Effect.succeed({
              kind: "unavailable",
              reason: { kind: "not-in-source" },
            }),
        }),
      };

      expect(
        Object.fromEntries(
          Object.entries(cases).map(
            ([name, { titles, locates, opened, outcome }]) => [
              name,
              {
                titles,
                locates: locates.length,
                opened: opened.length,
                outcome,
              },
            ],
          ),
        ),
      ).toEqual({
        install: {
          titles: [m.notice_open_mobile_reader_install()],
          locates: 1,
          opened: 0,
          outcome: { kind: "failed" },
        },
        turnOn: {
          titles: [m.notice_open_mobile_reader_turn_on()],
          locates: 1,
          opened: 0,
          outcome: { kind: "failed" },
        },
        update: {
          titles: [
            m.notice_open_mobile_reader_update({ plugin: "ZotLit Reader" }),
          ],
          locates: 1,
          opened: 0,
          outcome: { kind: "failed" },
        },
        notInCloud: {
          titles: [m.notice_open_mobile_not_in_cloud()],
          locates: 1,
          opened: 0,
          outcome: { kind: "failed" },
        },
      });
    }),
);

it.effect(
  "asks ZotLit Cloud when the last account read shows no plan or none yet, and lets its answer decide",
  () =>
    Effect.gen(function* () {
      const planEnded = yield* openWith(ANNOTATION, {
        plan: "none",
        locate: () =>
          Effect.succeed({
            kind: "unavailable",
            reason: { kind: "plan-required" },
          }),
      });
      const boughtJustNow = yield* openWith(ANNOTATION, { plan: "none" });
      const notReadYet = yield* openWith(ANNOTATION, { plan: "unknown" });

      expect({
        planEnded: [planEnded.titles, planEnded.locates.length],
        boughtJustNow: [boughtJustNow.outcome, boughtJustNow.locates.length],
        notReadYet: [notReadYet.outcome, notReadYet.locates.length],
      }).toEqual({
        planEnded: [[m.notice_open_mobile_plan_required()], 1],
        boughtJustNow: [{ kind: "reader" }, 1],
        notReadYet: [{ kind: "reader" }, 1],
      });
    }),
);

it.effect(
  "shows the reason ZotLit Cloud gives, with the zotero.org page of the item where the reason keeps it",
  () =>
    Effect.gen(function* () {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const answer = (kind: "not-in-source" | "several-files" | "offline") =>
        openWith(ANNOTATION, {
          locate: () =>
            Effect.succeed({ kind: "unavailable", reason: { kind } }),
        });
      const missing = yield* answer("not-in-source");
      const snapshot = yield* answer("several-files");
      const offline = yield* answer("offline");
      missing.notices[0]?.actions?.[0]?.run();

      expect({
        titles: [missing, snapshot, offline].flatMap(({ titles }) => titles),
        opened: [missing, snapshot, offline].flatMap(({ opened }) => opened),
      }).toEqual({
        titles: [
          m.notice_open_mobile_not_in_cloud(),
          m.notice_open_mobile_several_files(),
          m.notice_open_mobile_offline(),
        ],
        opened: [],
      });
      expect(open).toHaveBeenCalledWith(WEB);
    }),
);

it.effect(
  "tells the user that the attachment could not open when ZotLit Cloud fails or the Reader shows no view",
  () =>
    Effect.gen(function* () {
      const failed = yield* openWith(ANNOTATION, {
        locate: () =>
          Effect.fail(AccountApiFailed.make({ category: "malformed" })),
      });
      const notShown = yield* openWith(ANNOTATION, { shows: false });
      const invalid = yield* openWith({
        kind: "attachment",
        attachmentKey: "not a key",
      });

      expect(
        [failed, notShown, invalid].map(({ titles, outcome }) => [
          titles,
          outcome,
        ]),
      ).toEqual([
        [[m.notice_attachment_open_failed()], { kind: "failed" }],
        [[m.notice_attachment_open_failed()], { kind: "failed" }],
        [[], { kind: "unknown" }],
      ]);
    }),
);
