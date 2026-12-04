import { createFileRoute } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";

import { DiscordMark } from "#components/discord-mark.tsx";
import { RepoDatum, repoStatsQuery } from "#components/repo-datum.tsx";
import { SiteFooter } from "#components/site-footer.tsx";
import { pageHead } from "#lib/seo.ts";
import { repoUrl } from "#lib/shared.ts";
import { m } from "#paraglide/messages.js";

export const Route = createFileRoute("/_home/community")({
  component: Community,
  loader: ({ context }) =>
    context.queryClient.query({ ...repoStatsQuery, staleTime: "static" }),
  head: () =>
    pageHead({
      title: m.docs_nav_community(),
      description: m.docs_community_description(),
      path: "/community",
      card: { type: "community", alt: m.docs_community_og_alt() },
    }),
});

const destinations = () => [
  {
    label: m.docs_community_forum(),
    title: m.docs_community_ideas_title(),
    description: m.docs_community_ideas_description(),
    cta: m.docs_community_open_forum(),
    href: "https://forum.zotlit.com/",
    Mark: MessageSquare,
  },
  {
    label: m.docs_community_discord(),
    title: m.docs_community_chat_title(),
    description: m.docs_community_chat_description(),
    cta: m.docs_community_join(),
    href: "https://discord.gg/CpVTHcReAe",
    Mark: DiscordMark,
  },
];

function Community() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6 font-serif">
      <header className="max-w-2xl pt-16 pb-2">
        <p className="mb-4 label-voice text-xs font-semibold text-fd-primary">
          {m.docs_nav_community()}
        </p>
        <h1 className="mb-3 text-4xl leading-display font-medium text-balance lg:text-display">
          {m.docs_community_heading()}
        </h1>
        <p className="max-w-[46ch] text-lg text-fd-muted-foreground italic">
          {m.docs_community_intro()}
        </p>
        <RepoDatum className="mt-5" />
      </header>

      <section className="grid gap-7 py-10 sm:grid-cols-2">
        {destinations().map(
          ({ label, title, description, cta, href, Mark }) => (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              className="group relative flex min-h-63 flex-col border border-fd-border bg-fd-card p-7 no-underline shadow-stamp transition-all hover:-translate-x-0.5 hover:-translate-y-0.5 hover:border-fd-primary hover:shadow-stamp-hover"
            >
              <span
                aria-hidden
                className="absolute -top-1.75 right-7.5 h-9.5 w-5 bg-fd-primary [clip-path:polygon(0_0,100%_0,100%_100%,50%_74%,0_100%)]"
              />
              <Mark className="size-7 shrink-0 text-fd-primary" />
              <span className="mt-4 label-voice text-xs font-semibold text-fd-muted-foreground">
                {label}
              </span>
              <h2 className="mt-1 text-2xl leading-normal font-medium">
                {title}
              </h2>
              <p className="mt-2.5 leading-relaxed text-fd-muted-foreground">
                {description}
              </p>
              <span className="mt-auto inline-flex items-center gap-2 pt-6 label-voice text-xs font-semibold text-fd-primary">
                {cta}
                <span
                  aria-hidden
                  className="text-base transition-transform group-hover:translate-x-1"
                >
                  →
                </span>
              </span>
            </a>
          ),
        )}
      </section>

      <a
        href={`${repoUrl}/discussions`}
        className="mb-10 self-start text-sm text-fd-muted-foreground underline underline-offset-4 hover:text-fd-primary"
      >
        {m.docs_community_archive()}
      </a>

      <SiteFooter />
    </main>
  );
}
