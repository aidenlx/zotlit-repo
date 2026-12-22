import { afterEach, describe, expect, it, vi } from "vitest";

import { BaseNotice, loadingNotice } from "./notice.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

type Recorded = BaseNotice & {
  readonly buttons: { text: string; callback: (evt: MouseEvent) => void }[];
  readonly message: string;
};

describe("BaseNotice", () => {
  it("replaces the buttons and the loading bar when the message changes", () => {
    const notice = new BaseNotice(loadingNotice("Exporting"), 0) as Recorded;
    const toggle = vi.spyOn(notice.containerEl, "toggleClass");

    notice.setMessage({
      title: "Export failed",
      actions: [{ label: "Retry", run: () => {} }],
    });
    notice.setMessage({
      title: "Export failed again",
      actions: [{ label: "Report", run: () => {} }],
    });

    expect(toggle).toHaveBeenLastCalledWith("is-loading", false);
    expect(notice.buttons.map((button) => button.text)).toEqual(["Report"]);
    notice.setMessage("Done");
    expect(notice.buttons).toEqual([]);
  });

  it("keeps the buttons of a message that keeps the same actions, and runs the newest action", () => {
    const first = vi.fn();
    const second = vi.fn();
    const notice = new BaseNotice(
      {
        title: "Syncing",
        progress: { value: 1, max: 4 },
        actions: [{ label: "Stop", run: first }],
      },
      0,
    ) as Recorded;
    const button = notice.buttons[0];

    notice.setMessage({
      title: "Syncing",
      progress: { value: 2, max: 4 },
      actions: [{ label: "Stop", run: second }],
    });

    expect(notice.buttons).toHaveLength(1);
    expect(notice.buttons[0]).toBe(button);
    notice.buttons[0]!.callback({} as MouseEvent);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });
});
