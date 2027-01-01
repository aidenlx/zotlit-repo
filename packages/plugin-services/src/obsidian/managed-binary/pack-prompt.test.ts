import type { App } from "obsidian";
import { expect, it, onTestFinished, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import type { PackInstallState } from "./pack-install.ts";
import type { PackButton } from "./pack-prompt.ts";
import { packPrompt, runPackButton } from "./pack-prompt.ts";

it.each<
  [PackBinaryStatus | null, PackInstallState, PackButton["does"] | undefined]
>([
  [{ kind: "pack-absent" }, "idle", "install"],
  [{ kind: "pack-outdated" }, "idle", "install"],
  [{ kind: "pack-damaged" }, "idle", "install"],
  [{ kind: "plugin-outdated" }, "idle", "open-plugin-page"],
  [{ kind: "ready", version: "1.0.0" }, "idle", "open-pack-page"],
  [{ kind: "ready", version: "1.0.0" }, "installing", "open-pack-page"],
  [{ kind: "pack-absent" }, "installing", undefined],
  [{ kind: "pack-absent" }, "failed", "install"],
  [null, "failed", "install"],
  [null, "idle", undefined],
])(
  "for %o while the install is %s, the button does %s",
  (status, install, does) => {
    expect(packPrompt(status, install).button?.does).toBe(does);
  },
);

it("opens the list of installed plugins for a pack that did not start, as the community directory does not list the pack", () => {
  const settingsTabs: string[] = [];
  const open = vi.fn();
  vi.stubGlobal("window", { open });
  onTestFinished(() => void vi.unstubAllGlobals());
  const app = stubService<App>("App", {
    setting: stubService<App["setting"]>("App.setting", {
      open: () => {},
      openTabById: (id) => {
        settingsTabs.push(id);
        return null;
      },
    }),
  });
  const { button } = packPrompt({ kind: "failed", detail: "exit 1" }, "idle");
  const context = { app, readerId: "zotlit", install: () => {} };

  runPackButton(button!, context);

  expect(settingsTabs).toEqual(["community-plugins"]);
  expect(open).not.toHaveBeenCalled();
});
