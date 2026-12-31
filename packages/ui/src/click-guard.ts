export class ClickGuard {
  #armed = false;

  constructor(element: HTMLElement, signal: AbortSignal) {
    const options = { capture: true, signal };
    element.addEventListener(
      "pointerdown",
      () => {
        this.#armed = false;
      },
      options,
    );
    element.addEventListener(
      "click",
      (event) => {
        const fromKeyboard = event.detail === 0;
        if (!this.#armed || fromKeyboard) return;
        this.#armed = false;
        event.preventDefault();
        event.stopPropagation();
      },
      options,
    );
  }

  swallowClickOfPress(): void {
    this.#armed = true;
  }
}
