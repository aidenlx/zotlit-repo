import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";

import { paintCheck } from "./container-obsidian.ts";

function fakeWindow() {
  vi.useFakeTimers();
  let dom: string[] = [];
  let screen: string[] = [];
  let frameCallbacks: (() => void)[] = [];
  const document = {
    body: {
      insertAdjacentHTML: (_where: string, html: string) => {
        dom = [...dom, html];
      },
    },
    getElementById: (id: string) => ({
      remove: () => {
        dom = dom.filter((html) => !html.includes(`id="${id}"`));
      },
    }),
  };
  const requestAnimationFrame = (callback: () => void) => {
    frameCallbacks.push(callback);
  };
  const frames = setInterval(() => {
    const due = frameCallbacks;
    frameCallbacks = [];
    for (const callback of due) callback();
    setTimeout(() => {
      screen = dom;
    }, 0);
  }, 16);
  return {
    cdp: {
      send: async (_method: string, params: Record<string, unknown> = {}) => {
        const value: unknown = runInNewContext(String(params.expression), {
          document,
          requestAnimationFrame,
        });
        if (params.awaitPromise) await value;
        return {};
      },
    },
    shoot: async () =>
      JSON.stringify({
        samples: {
          "10,10": screen.some((html) => html.includes("run-container-paint"))
            ? "rgb(34, 85, 136)"
            : "rgb(255, 255, 255)",
        },
      }),
    [Symbol.dispose]: () => {
      clearInterval(frames);
      vi.useRealTimers();
    },
  };
}

test("the paint check captures the frame that shows its square", async () => {
  using window = fakeWindow();

  const check = paintCheck(window.cdp, window.shoot);
  check.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(100);

  await expect(check).resolves.toBeUndefined();
});
