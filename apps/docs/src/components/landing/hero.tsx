import { useEffect, useRef } from "react";

import { Actions, Highlighter } from "./parts.tsx";
import { Desk, DeskSpread, DeskStack } from "./replica/desk.tsx";

import { Message } from "#components/message.tsx";
import { m } from "#paraglide/messages.js";

export function Hero() {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const layers = [...el.querySelectorAll<HTMLElement>("[data-depth]")];
    let raf = 0;
    let x = 0;
    let y = 0;
    const apply = () => {
      raf = 0;
      for (const layer of layers) {
        const z = Number(layer.dataset["depth"]);
        layer.style.translate = `${(x * z * -7).toFixed(2)}px ${(y * z * -5).toFixed(2)}px`;
      }
    };
    const queue = () => {
      if (raf === 0) raf = requestAnimationFrame(apply);
    };
    const move = (e: PointerEvent) => {
      if (!fine.matches || still.matches) return;
      const r = el.getBoundingClientRect();
      x = ((e.clientX - r.left) / r.width - 0.5) * 2;
      y = ((e.clientY - r.top) / r.height - 0.5) * 2;
      queue();
    };
    const leave = () => {
      x = 0;
      y = 0;
      queue();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <section
      ref={ref}
      aria-labelledby="landing-title"
      className="relative overflow-hidden [--desk-s:1] min-[1280px]:max-[1360px]:[--desk-s:0.88] min-[1360px]:max-[1440px]:[--desk-s:0.94] min-[1800px]:[--desk-s:1.08] xl:flex xl:min-h-[max(720px,min(calc(100svh-56px-var(--fd-banner-height,0px)),calc(832px*var(--desk-s))))] xl:flex-col"
    >
      <Desk />
      <div className="relative z-20 mx-auto flex max-w-[640px] flex-col items-center px-4 pt-9 text-center sm:px-8 xl:w-full xl:max-w-none xl:flex-1 xl:justify-center xl:px-0 xl:pt-0 xl:pb-42.5">
        <div className="flex w-full max-w-[640px] flex-col items-center xl:[zoom:var(--desk-s)]">
          <h1
            id="landing-title"
            className="font-serif text-display leading-display font-medium tracking-display text-balance text-fd-foreground sm:text-6xl zh:leading-han-title zh:tracking-normal zh:wrap-anywhere zh:break-keep"
          >
            <Message
              text={m.docs_home_title({ mark: "{mark}" })}
              slots={{
                mark: <Highlighter>{m.docs_home_title_mark()}</Highlighter>,
              }}
            />
          </h1>
          <p className="mt-7 max-w-[34rem] text-lg text-pretty text-fd-muted-foreground sm:text-xl zh:wrap-anywhere zh:break-keep">
            {m.docs_home_lede()}
          </p>
          <Actions className="mt-9" />
          <p className="mt-4 text-sm text-fd-muted-foreground">
            {m.docs_home_requirements()}
          </p>
        </div>
      </div>
      <DeskSpread />
      <DeskStack />
    </section>
  );
}
