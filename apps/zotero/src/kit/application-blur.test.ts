import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {
    formatValue(): Promise<string | null> {
      return Promise.resolve(null);
    }
  };
});

import { Effect, Exit, Layer, ManagedRuntime, Scope } from "effect";

import { ApplicationBlur, layerApplicationBlur } from "./application-blur.ts";
import { layerZoteroWindows } from "./windows.ts";

function registerApplicationBlur(listener: () => void): Disposable {
  const runtime = ManagedRuntime.make(
    layerApplicationBlur.pipe(Layer.provide(layerZoteroWindows)),
  );
  const scope = Scope.makeUnsafe();
  runtime.runSync(
    Effect.flatMap(Effect.service(ApplicationBlur), (blur) =>
      Scope.provide(blur.observe(listener), scope),
    ),
  );
  return {
    [Symbol.dispose]: () => runtime.runSync(Scope.close(scope, Exit.void)),
  };
}

class FakeWindow extends EventTarget {
  setTimeout = globalThis.setTimeout;
  clearTimeout = globalThis.clearTimeout;
}

function appWindowOf(window: FakeWindow): nsIAppWindow {
  const docShell = {
    domWindow: window as mozIDOMWindowProxy,
  } satisfies Partial<nsIDocShell>;
  return { docShell } satisfies Partial<nsIAppWindow>;
}

let activeWindow: EventTarget | null;
let windows: FakeWindow[];
let windowMediatorListener: nsIWindowMediatorListener | undefined;

function stubServices(): void {
  (globalThis as { Services?: unknown }).Services = {
    focus: {
      get activeWindow() {
        return activeWindow;
      },
    },
    wm: {
      getEnumerator: () => windows,
      addListener(listener: nsIWindowMediatorListener) {
        windowMediatorListener = listener;
      },
      removeListener(listener: nsIWindowMediatorListener) {
        if (windowMediatorListener === listener) {
          windowMediatorListener = undefined;
        }
      },
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  activeWindow = null;
  windows = [new FakeWindow()];
  windowMediatorListener = undefined;
  stubServices();
});

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { Services?: unknown }).Services;
});

describe("registerApplicationBlur", () => {
  it("emits Application Blur when the deferred focus read is null", async () => {
    const onApplicationBlur = vi.fn();
    using _registration = registerApplicationBlur(onApplicationBlur);

    activeWindow = windows[0] ?? null;
    windows[0]?.dispatchEvent(new Event("deactivate"));
    expect(onApplicationBlur).not.toHaveBeenCalled();
    activeWindow = null;
    await vi.runAllTimersAsync();

    expect(onApplicationBlur).toHaveBeenCalledOnce();
  });

  it("stays silent when another Zotero window is active after the tick", async () => {
    const onApplicationBlur = vi.fn();
    using _registration = registerApplicationBlur(onApplicationBlur);

    windows[0]?.dispatchEvent(new Event("deactivate"));
    activeWindow = new FakeWindow();
    await vi.runAllTimersAsync();

    expect(onApplicationBlur).not.toHaveBeenCalled();
  });

  it("attaches to top-level windows opened after registration", async () => {
    const onApplicationBlur = vi.fn();
    using _registration = registerApplicationBlur(onApplicationBlur);
    const laterWindow = new FakeWindow();

    windowMediatorListener?.onOpenWindow(appWindowOf(laterWindow));
    laterWindow.dispatchEvent(new Event("deactivate"));
    await vi.runAllTimersAsync();

    expect(onApplicationBlur).toHaveBeenCalledOnce();
  });

  it("removes window listeners and pending checks on dispose", async () => {
    const onApplicationBlur = vi.fn();
    const registration = registerApplicationBlur(onApplicationBlur);

    windows[0]?.dispatchEvent(new Event("deactivate"));
    registration[Symbol.dispose]();
    windows[0]?.dispatchEvent(new Event("deactivate"));
    await vi.runAllTimersAsync();

    expect(onApplicationBlur).not.toHaveBeenCalled();
  });
});
