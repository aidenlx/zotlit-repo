import {
  Accordion,
  Accordions as BaseAccordions,
} from "fumadocs-ui/components/accordion";
import type { ComponentProps } from "react";
import { useEffect, useRef, useState } from "react";

export { Accordion };

export function Accordions({
  defaultValue,
  ...props
}: ComponentProps<typeof BaseAccordions>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState<unknown[]>(defaultValue ?? []);
  useEffect(() => {
    const openFromHash = () => {
      const target = document.getElementById(
        decodeURIComponent(window.location.hash.slice(1)),
      );
      if (!target || !rootRef.current?.contains(target)) return;
      const selected = target.getAttribute("data-accordion-value");
      if (selected)
        setValue((open) =>
          open.includes(selected) ? open : [selected, ...open],
        );
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);
  return (
    <BaseAccordions
      ref={rootRef}
      value={value}
      onValueChange={setValue}
      {...props}
    />
  );
}
