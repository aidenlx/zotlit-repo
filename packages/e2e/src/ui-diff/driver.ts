import { setTimeout as delay } from "node:timers/promises";

import type { CdpSession } from "@zotlit/scripts/obsidian-cdp";

import { PAGE_LIB } from "./page-lib.ts";
import { WINDOW } from "./paths.ts";

export type Loc =
  | string
  | {
      sel?: string;
      within?: string;
      label?: string;
      labelIncludes?: string;
      role?: string;
      text?: string;
      textIncludes?: string;
      placeholder?: string;
      any?: boolean;
      hidden?: boolean;
      nth?: number;
      last?: boolean;
    };

export interface Dump {
  styles: string[][];
  roots: { label: string; elements: unknown[] }[];
  app: { body: string; activeLeaf: string };
}

export interface Page {
  readonly session: CdpSession;
  ev<T = unknown>(expression: string): Promise<T>;
}

const KEY_CODES: Record<string, number> = {
  Escape: 27,
  Enter: 13,
  ArrowDown: 40,
  ArrowUp: 38,
  Tab: 9,
  Backspace: 8,
};

const SHIFT = 8;

export class Driver {
  known: number[] = [];
  readonly page: Page;
  constructor(page: Page) {
    this.page = page;
  }
  private send(method: string, params: Record<string, unknown>) {
    return this.page.session.send(method, params);
  }
  ev<T = unknown>(expression: string): Promise<T> {
    return this.page.ev<T>(expression);
  }
  async inject(): Promise<void> {
    await this.ev(PAGE_LIB);
  }
  js<T = unknown>(body: string): Promise<T> {
    return this.ev<T>(`(async () => {${body}})()`);
  }
  async wait(ms: number): Promise<void> {
    await delay(ms);
  }
  async waitFor(
    predicate: string,
    what: string,
    timeout = 8000,
  ): Promise<void> {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      if (await this.ev<boolean>(`!!(${predicate})`).catch(() => false)) return;
      await delay(100);
    }
    throw new Error(`timed out waiting for ${what}`);
  }
  has(loc: Loc): Promise<boolean> {
    return this.ev<boolean>(`!!__u.find(${JSON.stringify(loc)})`);
  }
  async waitLoc(loc: Loc, timeout = 8000): Promise<void> {
    await this.waitFor(
      `__u.find(${JSON.stringify(loc)})`,
      `element ${JSON.stringify(loc)}`,
      timeout,
    );
  }
  async point(loc: Loc): Promise<{ x: number; y: number }> {
    await this.waitLoc(loc);
    const found = JSON.stringify(loc);
    await this.ev(
      `(() => { __u.find(${found}).scrollIntoView({ block: "nearest", inline: "nearest" }); return true; })()`,
    );
    const at = await this.ev<{ x: number; y: number } | null>(
      `__u.center(${found})`,
    );
    if (!at) throw new Error(`no element ${found}`);
    return at;
  }
  async move(x: number, y: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  }
  async park(): Promise<void> {
    await this.move(-5, -5);
  }
  async hover(loc: Loc): Promise<void> {
    const at = await this.point(loc);
    await this.move(at.x, at.y);
    await delay(120);
  }
  async click(loc: Loc, button: "left" | "right" = "left"): Promise<void> {
    const { x, y } = await this.point(loc);
    await this.move(x, y);
    for (const type of ["mousePressed", "mouseReleased"])
      await this.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button,
        clickCount: 1,
      });
    await delay(150);
  }
  async key(key: string, shift = false): Promise<void> {
    const code = KEY_CODES[key] ?? 0;
    const base = {
      key,
      code: key,
      windowsVirtualKeyCode: code,
      nativeVirtualKeyCode: code,
      modifiers: shift ? SHIFT : 0,
    };
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    await delay(120);
  }
  async type(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
    await delay(150);
  }
  async command(id: string): Promise<void> {
    await this.ev(`app.commands.executeCommandById(${JSON.stringify(id)})`);
    await delay(200);
  }
  async settle(ms = 200): Promise<void> {
    await this.ev(`__u.settle(${ms})`);
  }
  async markBody(): Promise<void> {
    this.known = await this.ev<number[]>("__u.markBody()");
  }
  async openFile(path: string): Promise<void> {
    const file = JSON.stringify(path);
    await this.js(
      `const f = app.vault.getFileByPath(${file}); if (!f) throw new Error("missing " + ${file}); await app.workspace.getLeaf("tab").openFile(f); return true;`,
    );
    await delay(300);
  }
  async setTheme(theme: "light" | "dark"): Promise<void> {
    const name = theme === "dark" ? "obsidian" : "moonstone";
    await this.ev(`(() => { app.changeTheme("${name}"); return true; })()`);
    await this.waitFor(
      `document.body.classList.contains("theme-${theme}")`,
      `theme ${theme}`,
    );
    await delay(800);
  }
  async keyboardFocus(loc: Loc): Promise<void> {
    await this.waitLoc(loc);
    const found = JSON.stringify(loc);
    await this.ev(
      `(() => { const el = __u.find(${found}); const all = [...document.querySelectorAll("button, input, textarea, select, a[href], [tabindex]")].filter((e) => e.tabIndex >= 0 && __u.isVisible(e)); const prev = all[all.indexOf(el) - 1]; (prev ?? el).focus(); return true; })()`,
    );
    const already = await this.ev<boolean>(
      `document.activeElement === __u.find(${found})`,
    );
    await this.key("Tab", already);
    if (already) await this.key("Tab");
    await this.waitFor(
      `document.activeElement === __u.find(${found}) && document.activeElement.matches(":focus-visible")`,
      `keyboard focus on ${found}`,
      3000,
    );
  }
  async screenshot(): Promise<Buffer> {
    await this.ev(
      `(() => { const s = document.createElement("style"); s.id = "__u_shot"; s.textContent = "*{caret-color:transparent!important}.cm-cursor,.cm-dropCursor{visibility:hidden!important}.cm-lintRange{background-image:none!important}"; document.head.append(s); return true; })()`,
    );
    await this.send("Emulation.setDeviceMetricsOverride", {
      width: WINDOW.width,
      height: WINDOW.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(300);
    await this.ev("__u.settle(100)");
    const shot = (await this.send("Page.captureScreenshot", {
      format: "png",
    })) as { data: string };
    await this.ev(
      `(() => { document.getElementById("__u_shot")?.remove(); return true; })()`,
    );
    return Buffer.from(shot.data, "base64");
  }
  dump(): Promise<Dump> {
    return this.ev<Dump>(`__u.dump(${JSON.stringify(this.known)})`);
  }
}
