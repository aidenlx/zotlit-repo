import Giscus from "@giscus/react";
import { useHydrated } from "@tanstack/react-router";
import { useTheme } from "fumadocs-ui/provider/base";

import { cn } from "#lib/cn.ts";
import { repoSlug } from "#lib/shared.ts";
import { getLocale } from "#paraglide/runtime.js";

/** `term` is the path of the page without its locale, so that a title change cannot detach its thread. */
export function Comments({
  term,
  className,
}: {
  term: string;
  className?: string;
}) {
  const { resolvedTheme } = useTheme();
  const hydrated = useHydrated();

  if (!hydrated) return null;
  const origin = window.location.origin;

  return (
    <section className={cn("font-sans", className)}>
      <Giscus
        repo={repoSlug}
        repoId="R_kgDOGy2_uA"
        category="Docs Comments"
        categoryId="DIC_kwDOGy2_uM4DBbqz"
        mapping="specific"
        term={term}
        strict="1"
        reactionsEnabled="1"
        emitMetadata="0"
        inputPosition="top"
        theme={`${origin}/giscus/${resolvedTheme === "dark" ? "dark" : "light"}.css`}
        lang={getLocale()}
        loading="lazy"
        host="https://giscus.app"
      />
    </section>
  );
}
