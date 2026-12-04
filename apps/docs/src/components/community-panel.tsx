import { useQuery } from "@tanstack/react-query";
import { Users, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { communityDestinations } from "#components/community-destinations.tsx";
import { Message } from "#components/message.tsx";
import { Button } from "#components/ui/button.tsx";
import { TextLink } from "#components/ui/link.tsx";
import {
  WIDE_SCREEN_QUERY,
  panelWasClosed,
  rememberPanelClosed,
} from "#lib/community-panel.ts";
import { discordOnlineQuery } from "#lib/discord-presence.functions.ts";
import { useMediaQuery } from "#lib/use-media-query.ts";
import { m } from "#paraglide/messages.js";
import { localizeHref } from "#paraglide/runtime.js";

export function CommunityPanel() {
  const wide = useMediaQuery(WIDE_SCREEN_QUERY);
  const arrival = wide && !panelWasClosed();
  const [choice, setChoice] = useState<boolean>();
  const open = choice ?? arrival;
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const headingId = useId();
  const online = useDiscordOnline(open);

  function close() {
    setChoice(false);
    rememberPanelClosed();
  }

  useEffect(() => {
    if (!open) return;
    const onOutside = (event: Event) => {
      if (event.target instanceof Node && root.current?.contains(event.target))
        return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("focusin", onOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("focusin", onOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="pointer-events-none fixed end-4 bottom-4 z-30 flex flex-col-reverse items-end gap-3"
    >
      <Button
        ref={button}
        size="float"
        aria-label={m.docs_community_panel_button()}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => (open ? close() : setChoice(true))}
        className="pointer-events-auto"
      >
        {open ? <X aria-hidden /> : <Users aria-hidden />}
      </Button>
      <section
        id={panelId}
        hidden={!open}
        aria-labelledby={headingId}
        className="pointer-events-auto max-h-[calc(100dvh-6rem)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-card border border-transparent bg-fd-card shadow-ring transition-[opacity,translate] duration-200 ease-out motion-reduce:transition-opacity starting:translate-y-2 starting:opacity-0"
      >
        <h2
          id={headingId}
          className="px-4 pt-4 pb-3 text-base leading-snug font-semibold text-balance"
        >
          {m.docs_community_panel_heading()}
        </h2>
        <ul className="divide-y divide-fd-border border-y border-fd-border">
          {communityDestinations().map(({ id, label, href, Mark }) => (
            <li key={href}>
              <TextLink
                variant="row"
                href={href}
                target="_blank"
                rel="noreferrer noopener"
                aria-label={
                  id === "discord" && online !== null
                    ? m.docs_community_panel_discord_name({
                        name: label,
                        count: online,
                      })
                    : undefined
                }
              >
                <Mark className="size-5 shrink-0 text-fd-primary" />
                {label}{" "}
                {id === "discord" && online !== null && (
                  <span className="ms-auto font-normal text-fd-muted-foreground tabular-nums">
                    {m.docs_community_panel_online({ count: online })}
                  </span>
                )}
                <span className="sr-only"> {m.docs_opens_in_new_tab()}</span>
              </TextLink>
            </li>
          ))}
        </ul>
        <p className="px-4 py-3 text-sm text-fd-muted-foreground">
          <Message
            text={m.docs_community_panel_guide({ link: "{link}" })}
            slots={{
              link: (
                <TextLink href={localizeHref("/community")}>
                  {m.docs_community_panel_guide_link()}
                </TextLink>
              ),
            }}
          />
        </p>
      </section>
    </div>
  );
}

function useDiscordOnline(open: boolean) {
  return useQuery({ ...discordOnlineQuery, enabled: open }).data ?? null;
}
