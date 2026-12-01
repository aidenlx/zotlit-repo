// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { afterEach, describe, vi } from "vitest";

import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { renderRow } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { button } from "@zotlit/plugin-services/__fixtures__/managed-binary-rows.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { pandocEngineDefinition } from "./engine-settings-row.ts";
import { layerPandocEngine } from "./service.ts";

import { changeSignal } from "#__fixtures__/change-signal.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const ENGINE = new Uint8Array(new TextEncoder().encode("pandoc wasm bytes"));

const PINS = await acceptedPins({ "pandoc-engine": ENGINE });

const engineRow = Effect.fnUntraced(function* (file: Uint8Array | null) {
  const services = yield* Layer.build(
    Layer.merge(
      layerPandocEngine.pipe(
        Layer.provide(layerPackDevice(packDevice(file, "1.2.0", PINS))),
      ),
      testPluginHost({ manifest: { id: "zotlit" } }).layer,
    ),
  );
  const { tab } = yield* scopedSettingTab(services);
  const row = pandocEngineDefinition(
    stubService<SettingTabContext>("SettingTabContext", { tab }),
  );
  const setting = renderRow(row);
  yield* Effect.addFinalizer(() => Effect.sync(() => setting.cleanup?.()));
  const desc: unknown = Reflect.get(setting, "desc");
  if (!(desc instanceof DocumentFragment))
    return yield* cannotFail(
      "The Pandoc engine row renders its description as a fragment",
      desc,
    );
  const status = () => desc.querySelector("[role=status]")?.textContent;
  const painted = changeSignal();
  const statusEl = desc.querySelector<HTMLElement>("[role=status]")!;
  const setText = statusEl.setText.bind(statusEl);
  vi.spyOn(statusEl, "setText").mockImplementation((text) => {
    setText(text);
    painted.notify();
  });
  return {
    row,
    setting,
    desc,
    status,
    shows: (text: string) =>
      Effect.promise(() => painted.until(() => status() === text)),
  };
});

describe("the Pandoc engine row", () => {
  it.effect(
    "asks to install the pack, opens its page, and states Pandoc's licence with its source",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { row, setting, desc, shows } = yield* engineRow(null);

          expect(row).toMatchObject({
            id: "settings_citation_engine",
            name: m.settings_citation_engine_name(),
            desc: m.settings_citation_engine_desc(),
          });
          expect(desc.textContent).toContain(
            m.settings_citation_engine_licence(),
          );
          const source = desc.querySelector("a");
          expect(source?.textContent).toBe(m.settings_citation_engine_source());
          expect(source?.getAttribute("href")).toBe(
            "https://github.com/jgm/pandoc",
          );
          yield* shows(
            `${m.settings_resource_pack_status_absent()} ${m.settings_citation_engine_fallback()}`,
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

  it.effect("shows the pack's version once the pack holds the engine", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const file = yield* Effect.promise(() =>
          packFile({ "pandoc-engine": ENGINE }),
        );
        const { shows } = yield* engineRow(file);

        yield* shows(
          m.settings_resource_pack_status_ready({ version: "1.2.0" }),
        );
      }),
    ),
  );
});
