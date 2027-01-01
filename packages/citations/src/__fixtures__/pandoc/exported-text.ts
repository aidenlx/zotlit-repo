import { Window } from "happy-dom";

export function exportedText(html: Uint8Array) {
  using stack = new DisposableStack();
  const window = stack.adopt(new Window(), (value) => value.close());
  const page = new window.DOMParser().parseFromString(
    new TextDecoder().decode(html),
    "text/html",
  );
  const citations = Array.from(
    page.querySelectorAll("[data-cites]"),
    (el) => el.textContent,
  );
  const references = Array.from(page.querySelectorAll('[id^="ref-"]'), (el) =>
    el.textContent.trim().replaceAll(/\s+/g, " "),
  );
  return { citations, references };
}
