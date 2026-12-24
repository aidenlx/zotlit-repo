import { describe, expect, it } from "vitest";

import { readAndroidScreen, screenElements } from "./android-screen.ts";

describe("screenElements", () => {
  it("names each element by its text or its description, tells the content of a WebView apart, and leaves out one with no name or no size", () => {
    const dump = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" class="android.widget.FrameLayout" content-desc="" checked="false" bounds="[0,0][320,640]" hint=""><node index="0" text="Welcome" class="android.webkit.WebView" content-desc="" bounds="[0,0][320,640]"><node index="0" text="Keep &amp; read &#10003;" class="android.widget.TextView" content-desc="" bounds="[16,40][200,88]" /></node><node index="1" text="" class="android.widget.Button" content-desc="More options" bounds="[272,24][320,72]" /><node index="2" text="Off the screen" class="android.view.View" content-desc="" bounds="[0,640][320,640]" /></node></hierarchy>`;
    expect(screenElements(dump)).toEqual([
      { name: "Welcome", native: false, box: [0, 0, 320, 640] },
      { name: "Keep & read ✓", native: false, box: [16, 40, 200, 88] },
      { name: "More options", native: true, box: [272, 24, 320, 72] },
    ]);
  });

  it("lists the entries of a native menu once and before the window that opened it", () => {
    const menu = `<hierarchy rotation="0"><node text="Sort" class="android.widget.TextView" content-desc="" bounds="[164,411][191,430]" /></hierarchy>`;
    const dump = `<displays><display id="0"><window index="0" title="Pop-Up Window" type="TYPE_APPLICATION">${menu}</window><window index="1" title="Obsidian" type="TYPE_APPLICATION"><window index="0" title="Pop-Up Window" type="TYPE_APPLICATION">${menu}</window><hierarchy rotation="0"><node text="" class="android.view.View" content-desc="More options" bounds="[248,544][304,600]" /></hierarchy></window></display></displays>`;
    expect(screenElements(dump).map(({ name }) => name)).toEqual([
      "Sort",
      "More options",
    ]);
  });

  it("reads the screen again when it moved and Android gave windows with no elements", async () => {
    const dumps = [
      `<displays><display id="0"></display></displays>`,
      `<displays><display id="0"><window index="0"><hierarchy rotation="0"><node text="Sort" class="android.widget.TextView" content-desc="" bounds="[0,0][20,20]" /></hierarchy></window></display></displays>`,
    ];
    const elements = await readAndroidScreen(() =>
      Promise.resolve(dumps.shift() ?? ""),
    );
    expect(elements.map(({ name }) => name)).toEqual(["Sort"]);
  });
});
