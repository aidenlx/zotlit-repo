import type { SettingTabContext } from "#obsidian/setting-tab/context.ts";
// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Stream } from "effect";
import { afterEach, describe, vi } from "vitest";

import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { renderRow } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { PACK_COMPAT } from "@zotlit/resource-pack/format.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "./__fixtures__.ts";
import type { PackBinary, PackBinaryApi } from "./pack-binary.ts";
import { layerPackBinary } from "./pack-binary.ts";
import type { PackBinaryTag } from "./pack-row.ts";
import { packBinaryDefinition } from "./pack-row.ts";

import { button } from "#__fixtures__/managed-binary-rows.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";
import { layerSearchComponentInEngine } from "#obsidian/item-lookup/search-component.ts";
import { layerSearchIndex } from "#obsidian/search-index/service.ts";
import { searchIndexDefinition } from "#obsidian/search-index/settings-row.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const BINARY = new TextEncoder().encode("test binary");
const PINS = await acceptedPins({ "test-binary": BINARY });
const FALLBACK = "Without it, ZotLit uses its own reader.";

interface Started extends Disposable {
  readonly bytes: Uint8Array;
}

const TEST_BINARY: PackBinary<Started> = {
  id: "test-binary",
  label: "Test binary",
  logCategory: ["managed-binary", "test-binary"],
  createEngine: (bytes) =>
    Promise.resolve({ bytes, [Symbol.dispose]: () => undefined }),
};

class TestBinary extends Context.Service<TestBinary, PackBinaryApi<Started>>()(
  "zotlit/managed-binary/TestBinary",
) {}

const statusSignals = (setting: ReturnType<typeof renderRow>) => {
  const status = () =>
    (setting.desc as unknown as DocumentFragment).querySelector("[role=status]")
      ?.textContent;
  const statusUntil = (holds: (text: string | null | undefined) => boolean) =>
    Effect.callback<void>((resume) => {
      if (holds(status())) return resume(Effect.void);
      const observer = new MutationObserver(() => {
        if (!holds(status())) return;
        observer.disconnect();
        resume(Effect.void);
      });
      observer.observe(setting.desc as unknown as DocumentFragment, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      return Effect.sync(() => observer.disconnect());
    });
  const statusBecomes = (expected: string) =>
    Effect.andThen(
      statusUntil((text) => text === expected),
      Effect.sync(() => expect(status()).toBe(expected)),
    );
  return { status, statusUntil, statusBecomes };
};

const showRow = Effect.fnUntraced(function* (
  pack: Uint8Array | ReturnType<typeof packDevice> | null,
) {
  const device =
    pack === null || pack instanceof Uint8Array
      ? packDevice(pack, "1.2.0", PINS)
      : pack;
  const services = yield* Layer.build(
    Layer.merge(
      layerPackBinary(TestBinary, TEST_BINARY).pipe(
        Layer.provide(layerPackDevice(device)),
      ),
      testPluginHost({ manifest: { id: "zotlit" } }).layer,
    ),
  );
  const { tab } = yield* scopedSettingTab(services);
  const row = packBinaryDefinition(
    tab,
    TestBinary as unknown as PackBinaryTag,
    {
      id: "settings_test_binary",
      name: "Test binary",
      desc: "Reads test files.",
      fallback: FALLBACK,
    },
  );
  const setting = renderRow(row);
  yield* Effect.addFinalizer(() => Effect.sync(() => setting.cleanup?.()));
  const { status, statusUntil, statusBecomes } = statusSignals(setting);
  const ready = Stream.runHead(
    Stream.filter(
      Context.get(services, TestBinary).changes,
      ({ kind }) => kind === "ready",
    ),
  );
  return { row, setting, status, statusUntil, statusBecomes, ready };
});

describe("the row of a Managed Binary of the pack", () => {
  it.effect("says that it checks the pack until the status is known", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const file = yield* Effect.promise(() =>
          packFile({ "test-binary": BINARY }),
        );
        const { status, statusBecomes, ready } = yield* showRow(file);

        expect(status()).toBe(m.settings_resource_pack_status_checking());
        yield* ready;
        yield* statusBecomes(
          m.settings_resource_pack_status_ready({ version: "1.2.0" }),
        );
      }),
    ),
  );

  it.effect("asks to install the pack and opens its page", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { setting, statusBecomes } = yield* showRow(null);

        yield* statusBecomes(
          `${m.settings_resource_pack_status_absent()} ${FALLBACK}`,
        );
        const open = vi.spyOn(window, "open").mockReturnValue(null);
        const action = button(setting);
        expect(action.text).toBe(m.settings_resource_pack_open());
        action.click();
        expect(open.mock.calls).toEqual([
          ["obsidian://show-plugin?id=zotlit-resources"],
        ]);
      }),
    ),
  );

  for (const [name, compat, sentence, page] of [
    [
      "an old pack",
      PACK_COMPAT - 1,
      m.settings_resource_pack_status_pack_outdated,
      "obsidian://show-plugin?id=zotlit-resources",
    ],
    [
      "a pack newer than ZotLit reads",
      PACK_COMPAT + 1,
      m.settings_resource_pack_status_plugin_outdated,
      "obsidian://show-plugin?id=zotlit",
    ],
  ] as const) {
    it.effect(`names the plugin to update for ${name} and opens its page`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const file = yield* Effect.promise(() =>
            packFile({ "test-binary": BINARY }, compat),
          );
          const { setting, statusBecomes } = yield* showRow(file);

          yield* statusBecomes(`${sentence()} ${FALLBACK}`);
          const open = vi.spyOn(window, "open").mockReturnValue(null);
          button(setting).click();
          expect(open.mock.calls).toEqual([[page]]);
        }),
      ),
    );
  }

  it.effect(
    "follows a pack that Obsidian installs while the row is shown",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const device = packDevice(null, "1.2.0", PINS);
          const { status, statusUntil, statusBecomes, ready } =
            yield* showRow(device);
          yield* statusUntil(
            (text) =>
              text?.includes(m.settings_resource_pack_status_absent()) ?? false,
          );
          expect(status()).toContain(m.settings_resource_pack_status_absent());

          device.install(
            yield* Effect.promise(() => packFile({ "test-binary": BINARY })),
          );
          device.announce();

          yield* ready;
          yield* statusBecomes(
            m.settings_resource_pack_status_ready({ version: "1.2.0" }),
          );
        }),
      ),
  );

  it.effect("asks to reinstall a pack that is no pack file", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { statusBecomes } = yield* showRow(
          new TextEncoder().encode("module.exports = {};\n"),
        );

        yield* statusBecomes(
          `${m.settings_resource_pack_status_damaged()} ${FALLBACK}`,
        );
      }),
    ),
  );
});

const searchIndexRow = Effect.fnUntraced(function* (answer: PackBinaryStatus) {
  const services = yield* Layer.build(
    Layer.merge(
      layerSearchIndex.pipe(
        Layer.provide([
          layerPackDevice(
            packDevice(
              yield* Effect.promise(() => packFile({ "test-binary": BINARY })),
              "1.2.0",
              PINS,
            ),
          ),
          layerSearchComponentInEngine,
          Layer.mock(ZoteroReads, {
            changes: Stream.never,
            reads: stubService<ZoteroReadsApi>("ZoteroReadsApi", {
              SearchIndexStatus: () => Effect.succeed(answer) as never,
            }),
          }),
        ]),
      ),
      testPluginHost({ manifest: { id: "zotlit" } }).layer,
    ),
  );
  const { tab } = yield* scopedSettingTab(services);
  const row = searchIndexDefinition(
    stubService<SettingTabContext>("SettingTabContext", { tab }),
  );
  const setting = renderRow(row);
  yield* Effect.addFinalizer(() => Effect.sync(() => setting.cleanup?.()));
  const { statusBecomes } = statusSignals(setting);
  return { row, statusBecomes };
});

describe("the Search index row", () => {
  it.effect("shows the state of the search index", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { row, statusBecomes } = yield* searchIndexRow({
          kind: "ready",
          version: "1",
        });

        expect(row).toMatchObject({
          id: "settings_search_index",
          name: m.settings_search_index_name(),
          desc: m.settings_search_index_desc(),
        });
        yield* statusBecomes(m.settings_search_index_ready());
      }),
    ),
  );

  it.effect("names why the search index is not complete", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const detail = "The search index is not complete: disk I/O error";
        const { statusBecomes } = yield* searchIndexRow({
          kind: "failed",
          detail,
        });

        yield* statusBecomes(
          m.settings_resource_pack_status_failed({ detail }),
        );
      }),
    ),
  );
});
