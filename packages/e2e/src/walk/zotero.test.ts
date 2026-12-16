import { describe, expect, it } from "vitest";

import { indexMessages, stepLine } from "./emit.ts";
import { elementKind, isPasswordField, menuAncestorsOpen } from "./locator.ts";
import { captions, stepLabel } from "./recording.ts";
import { parseRequest } from "./request.ts";
import { screenPoint } from "./zotero-locator.ts";
import { parseZoteroRequest } from "./zotero-request.ts";
import { pickX11Window, xdotoolChord } from "./zotero.ts";

const messages = indexMessages({ zotero_allow: "Allow" });

describe("parseZoteroRequest", () => {
  it("parses look, shot and the location verbs", () => {
    expect(parseZoteroRequest(["look"])).toEqual({ verb: "zoteroLook" });
    expect(parseZoteroRequest(["look", ".reader"])).toEqual({
      verb: "zoteroLook",
      within: ".reader",
    });
    expect(parseZoteroRequest(["shot", "permission"])).toEqual({
      verb: "zoteroShot",
      name: "permission",
    });
    expect(
      parseZoteroRequest(["click", '{"role":"button","name":"Allow"}']),
    ).toEqual({
      verb: "zoteroClick",
      loc: { role: "button", name: "Allow" },
    });
    expect(parseZoteroRequest(["dblclick", "#row"])).toEqual({
      verb: "zoteroDoubleClick",
      loc: "#row",
    });
    expect(parseZoteroRequest(["rightclick", "#row"])).toEqual({
      verb: "zoteroRightClick",
      loc: "#row",
    });
    expect(parseZoteroRequest(["sees", "#row"])).toEqual({
      verb: "zoteroSees",
      loc: "#row",
    });
    expect(parseZoteroRequest(["gone", "#row"])).toEqual({
      verb: "zoteroGone",
      loc: "#row",
    });
  });

  it("parses type and press, and refuses a Zotero secret", () => {
    expect(parseZoteroRequest(["type", "teaching"])).toEqual({
      verb: "zoteroType",
      text: "teaching",
    });
    expect(() =>
      parseZoteroRequest(["type", "--secret", "WALK_SECRET_TOKEN"], {
        WALK_SECRET_TOKEN: "secret value",
      }),
    ).toThrow("Zotero type does not accept --secret");
    expect(parseZoteroRequest(["press", "Ctrl+p"])).toEqual({
      verb: "zoteroPress",
      chord: "Ctrl+p",
    });
  });

  it("routes the zotero prefix and refuses an unknown verb", () => {
    expect(parseRequest(["zotero", "look"])).toEqual({ verb: "zoteroLook" });
    expect(() => parseZoteroRequest(["hover", "#x"])).toThrow(
      "Unknown Zotero walk command hover",
    );
    const defaultShot = parseZoteroRequest(["shot"]);
    if (defaultShot.verb !== "zoteroShot")
      throw new Error("shot did not parse as a Zotero shot");
    expect(defaultShot.name).toMatch(/^zotero-shot-/);
  });
});

describe("Zotero step lines", () => {
  it("writes calls to the exported walk functions", () => {
    expect(
      stepLine(
        {
          verb: "zoteroClick",
          loc: { role: "button", name: "Allow" },
        },
        messages,
      ),
    ).toBe(
      'await walk.zoteroClick(run.vaultId, { role: "button", name: run.m.zotero_allow() });',
    );
    expect(stepLine({ verb: "zoteroType", text: "teaching" }, messages)).toBe(
      'await walk.zoteroType(run.vaultId, "teaching");',
    );
    expect(stepLine({ verb: "zoteroPress", chord: "Escape" }, messages)).toBe(
      'await walk.zoteroPress(run.vaultId, "Escape");',
    );
    expect(stepLine({ verb: "zoteroDoubleClick", loc: "#row" }, messages)).toBe(
      'await walk.zoteroDoubleClick(run.vaultId, "#row");',
    );
    expect(stepLine({ verb: "zoteroRightClick", loc: "#row" }, messages)).toBe(
      'await walk.zoteroRightClick(run.vaultId, "#row");',
    );
    expect(stepLine({ verb: "zoteroSees", loc: "#row" }, messages)).toBe(
      'await walk.zoteroSees(run.vaultId, "#row");',
    );
    expect(stepLine({ verb: "zoteroGone", loc: "#row" }, messages)).toBe(
      'await walk.zoteroGone(run.vaultId, "#row");',
    );
  });
});

describe("Zotero captions", () => {
  it("labels each Zotero step as a Zotero action", () => {
    expect(
      stepLabel({
        n: 1,
        step: {
          verb: "zoteroClick",
          loc: { role: "button", name: "Allow" },
        },
      }),
    ).toBe('1. zotero click button "Allow"');
    expect(
      stepLabel({
        n: 2,
        step: { verb: "zoteroType", text: "teaching" },
      }),
    ).toBe('2. zotero type "teaching"');
    expect(
      stepLabel({
        n: 3,
        step: { verb: "zoteroPress", chord: "Enter" },
      }),
    ).toBe("3. zotero press Enter");
    expect(
      captions(
        [
          {
            n: 1,
            step: { verb: "zoteroPress", chord: "Escape" },
            startMs: 1000,
            endMs: 1200,
          },
        ],
        0,
      ),
    ).toContain("1. zotero press Escape");
  });
});

describe("field and popup rules", () => {
  it("uses localName for HTML fields and detects password fields", () => {
    expect(elementKind({ localName: "input", tagName: "html:input" })).toBe(
      "input",
    );
    expect(
      elementKind({ localName: "textarea", tagName: "html:textarea" }),
    ).toBe("textarea");
    expect(elementKind({ localName: "button", tagName: "html:button" })).toBe(
      "button",
    );
    expect(elementKind({ localName: "select", tagName: "html:select" })).toBe(
      "select",
    );
    expect(
      isPasswordField({
        localName: "input",
        tagName: "html:input",
        getAttribute: (name) => (name === "type" ? "password" : null),
      }),
    ).toBe(true);
    expect(isPasswordField({ localName: "textbox", type: "password" })).toBe(
      true,
    );
    expect(isPasswordField({ localName: "input", type: "text" })).toBe(false);
    expect(isPasswordField(null)).toBe(false);
  });

  it("counts menu items only when every ancestor popup is open", () => {
    expect(menuAncestorsOpen([])).toBe(true);
    expect(menuAncestorsOpen(["open"])).toBe(true);
    expect(menuAncestorsOpen(["closed"])).toBe(false);
    expect(menuAncestorsOpen(["open", "hiding"])).toBe(false);
    expect(menuAncestorsOpen(["open", null])).toBe(false);
  });
});

describe("screenPoint", () => {
  it("aims at the centre of a rectangle on the screen", () => {
    expect(
      screenPoint(
        { x: 313, y: 460 },
        { left: 555, top: 69, width: 84, height: 23 },
      ),
    ).toEqual({ x: 910, y: 541 });
  });

  it("scales CSS coordinates to device pixels", () => {
    expect(
      screenPoint(
        { x: 10, y: 20 },
        { left: 5, top: 6, width: 10, height: 12 },
        2,
      ),
    ).toEqual({ x: 40, y: 64 });
  });
});

describe("xdotoolChord", () => {
  it("maps walk key names and modifiers to xdotool", () => {
    expect(xdotoolChord("Enter")).toBe("Return");
    expect(xdotoolChord("Escape")).toBe("Escape");
    expect(xdotoolChord("Tab")).toBe("Tab");
    expect(xdotoolChord("ArrowDown")).toBe("Down");
    expect(xdotoolChord("Space")).toBe("space");
    expect(xdotoolChord("Ctrl+p")).toBe("ctrl+p");
    expect(xdotoolChord("Shift+Tab")).toBe("shift+Tab");
    expect(xdotoolChord("Meta+ArrowLeft")).toBe("super+Left");
    expect(xdotoolChord("Alt+Ctrl+a")).toBe("alt+ctrl+a");
  });

  it("refuses an unknown modifier or key", () => {
    expect(() => xdotoolChord("Hyper+p")).toThrow("Unknown modifier Hyper");
    expect(() => xdotoolChord("Return2")).toThrow("Unknown key Return2");
  });
});

describe("pickX11Window", () => {
  const target = {
    title: "Local API Authorization",
    screenX: 309,
    screenY: 460,
    outerWidth: 661,
    outerHeight: 104,
  };
  const dialog = {
    id: "14680165",
    name: "Local API Authorization",
    x: 309,
    y: 460,
    width: 661,
    height: 104,
  };
  const main = {
    id: "14680107",
    name: "My Library - Zotero",
    x: 0,
    y: 0,
    width: 1000,
    height: 600,
  };

  it("picks the window with the matching title and geometry", () => {
    expect(pickX11Window([main, dialog], target)).toEqual(dialog);
  });

  it("matches by geometry when the title changed", () => {
    const changed = { ...dialog, name: "Other title" };
    expect(pickX11Window([main, changed], target)).toEqual(changed);
  });

  it("matches a single window and refuses an empty list", () => {
    expect(
      pickX11Window([{ ...main, name: "Something" }], target),
    ).toMatchObject({ id: main.id });
    expect(pickX11Window([], target)).toBeUndefined();
  });
});
