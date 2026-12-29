import { cn } from "#utils.ts";

const REGISTERS_MS = 100;

export class LiveRegion implements Disposable {
  #el: HTMLElement | null = null;

  say(text: string): void {
    this.#el?.remove();
    const el = activeDocument.body.createDiv({
      cls: cn("zt:sr-only"),
      attr: { role: "status" },
    });
    this.#el = el;
    // A screen reader reads only the changes of a region that it knows.
    el.win.setTimeout(() => el.setText(text), REGISTERS_MS);
  }

  [Symbol.dispose](): void {
    this.#el?.remove();
  }
}
