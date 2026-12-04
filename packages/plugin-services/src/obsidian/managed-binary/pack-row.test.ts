import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import { packRowText, packStatusTarget } from "./pack-row.ts";

const FALLBACK = "Without it, ZotLit uses its own reader.";
const READY: PackBinaryStatus = { kind: "ready", version: "1.2.0" };

describe("the text of the row of a Managed Binary of the pack", () => {
  it("says that it checks the pack until the status is known", () => {
    expect(packRowText(null, {})).toBe(
      m.settings_resource_pack_status_checking(),
    );
  });

  it("says the checking sentence of the binary where it names one", () => {
    expect(packRowText(null, { checking: "Looking for the reader." })).toBe(
      "Looking for the reader.",
    );
  });

  it("says the version of a pack that is ready", () => {
    expect(packRowText(READY, { fallback: FALLBACK })).toBe(
      m.settings_resource_pack_status_ready({ version: "1.2.0" }),
    );
  });

  it("says the ready sentence of the binary in place of the version", () => {
    expect(packRowText(READY, { ready: "The reader is ready." })).toBe(
      "The reader is ready.",
    );
  });

  it("says the state of a pack that does not serve, then what ZotLit does without it", () => {
    expect(packRowText({ kind: "pack-absent" }, { fallback: FALLBACK })).toBe(
      `${m.settings_resource_pack_status_absent()} ${FALLBACK}`,
    );
  });

  it("says the state of a pack that does not serve alone where the binary has no fallback", () => {
    expect(packRowText({ kind: "pack-damaged" }, {})).toBe(
      m.settings_resource_pack_status_damaged(),
    );
  });
});

describe("the page that the button of the row opens", () => {
  it("opens the page of the pack where the pack is absent", () => {
    expect(packStatusTarget({ kind: "pack-absent" })).toBe("pack-page");
  });

  it("opens the page of ZotLit for a pack newer than ZotLit reads", () => {
    expect(packStatusTarget({ kind: "plugin-outdated" })).toBe("plugin-page");
  });
});
