import type { Mock } from "vitest";
import { vi } from "vitest";

export function stubBrowserWindow(): { readonly open: Mock<Window["open"]> } {
  const events = new EventTarget();
  const open = vi.fn<Window["open"]>(() => null);
  for (const name of [
    "addEventListener",
    "removeEventListener",
    "dispatchEvent",
  ] as const)
    vi.stubGlobal(name, events[name].bind(events));
  vi.stubGlobal("open", open);
  vi.stubGlobal("localStorage", {});
  return { open };
}
