/** @jsxImportSource preact */
import type { Edge } from "#/core/shell/edge.ts";
import type { ToolWords } from "#/core/shell/tools.ts";
import { useAtomValue } from "@effect/atom-react";
import { cva } from "class-variance-authority";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";

import { useChrome } from "#/core/chrome/model.ts";
import { isUpright } from "#/core/shell/edge.ts";

export const NAME_STAYS_MS = 1200;

const box = cva(
  "zpr:pointer-events-none zpr:absolute zpr:z-20 zpr:w-max zpr:max-w-60",
  {
    variants: {
      side: {
        top: "zpr:bottom-full zpr:left-(--zpr-at,50%) zpr:mb-2 zpr:-translate-x-(--zpr-at,50%)",
        bottom:
          "zpr:top-full zpr:left-(--zpr-at,50%) zpr:mt-2 zpr:-translate-x-(--zpr-at,50%)",
        left: "zpr:top-(--zpr-at,50%) zpr:right-full zpr:mr-2 zpr:-translate-y-(--zpr-at,50%)",
        right:
          "zpr:top-(--zpr-at,50%) zpr:left-full zpr:ml-2 zpr:-translate-y-(--zpr-at,50%)",
      } satisfies Record<Edge, string>,
    },
  },
);

export function ToolWordsBox(props: {
  readonly side: Edge;
  readonly levelWith?: (words: ToolWords) => Element | null | undefined;
}): JSX.Element {
  const { registry, toolWords, tools } = useChrome();
  const { side, levelWith } = props;
  const words = useAtomValue(toolWords);
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const own = element.current!;
    const tool = words && levelWith?.(words);
    if (!tool) return;
    const place = () => {
      const { top, left, width, height } = tool.getBoundingClientRect();
      const around = own.parentElement!.getBoundingClientRect();
      const at = isUpright(side)
        ? (top + height / 2 - around.top) / around.height
        : (left + width / 2 - around.left) / around.width;
      own.style.setProperty("--zpr-at", `${at * 100}%`);
    };
    const lifetime = new AbortController();
    // The row sets the width of its tools after this effect, and slides later.
    const { ResizeObserver } = own.ownerDocument.defaultView!;
    const observer = new ResizeObserver(place);
    for (const element of [tool, own.parentElement!]) observer.observe(element);
    tool.parentElement!.addEventListener("scroll", place, lifetime);
    return () => {
      observer.disconnect();
      lifetime.abort();
    };
  }, [words, levelWith, side]);
  useEffect(() => {
    if (!words || words.kind === "held-name") return;
    const window = element.current!.ownerDocument.defaultView!;
    const go = () => {
      if (registry.get(toolWords) === words) tools.tell(null);
    };
    if (words.kind === "name") {
      const timer = window.setTimeout(go, NAME_STAYS_MS);
      return () => window.clearTimeout(timer);
    }
    const next = new AbortController();
    // Obsidian stops its keys at the window, and hears them there first: the same key can have told new words.
    for (const type of ["pointerdown", "keydown"] as const)
      window.addEventListener(type, go, {
        signal: next.signal,
        capture: true,
      });
    return () => next.abort();
  }, [registry, toolWords, words, tools]);
  return (
    <div ref={element} role="status" className={box({ side })}>
      {words && (
        <div
          data-zpr-part="tool-words"
          data-kind={words.kind}
          aria-hidden={words.kind !== "reason"}
          className="zpr:rounded-md zpr:border zpr:border-border zpr:bg-pop zpr:px-2 zpr:py-1 zpr:text-sm zpr:text-foreground zpr:shadow-md zpr:data-[kind=name]:hidden zpr:finger:data-[kind=name]:block"
        >
          {words.text}
        </div>
      )}
    </div>
  );
}
