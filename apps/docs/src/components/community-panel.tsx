import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, MessagesSquare, X } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { communityDestinations } from "#components/community-destinations.tsx";
import { Button } from "#components/ui/button.tsx";
import { TextLink } from "#components/ui/link.tsx";
import { cn } from "#lib/cn.ts";
import {
  WIDE_SCREEN_QUERY,
  panelWasClosed,
  rememberPanelClosed,
} from "#lib/community-panel.ts";
import { discordOnlineQuery } from "#lib/discord-presence.functions.ts";
import { useMediaQuery } from "#lib/use-media-query.ts";
import { m } from "#paraglide/messages.js";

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
  const zone = useReadingZone();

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
        aria-label={
          !open && zone === "end"
            ? m.docs_community_panel_button_end()
            : m.docs_community_panel_button()
        }
        aria-expanded={open}
        aria-controls={panelId}
        data-zone={open ? undefined : zone}
        onClick={() => (open ? close() : setChoice(true))}
        className="pointer-events-auto"
      >
        <TriggerLabel zone="top" />
        <TriggerLabel zone="end" />
        {open ? (
          <X aria-hidden />
        ) : (
          <MessagesSquare aria-hidden className="translate-y-px" />
        )}
        <TriggerLabel zone="top">{m.docs_community_trigger_top()}</TriggerLabel>
        <TriggerLabel zone="end">{m.docs_community_trigger_end()}</TriggerLabel>
      </Button>
      <section
        id={panelId}
        hidden={!open}
        aria-labelledby={headingId}
        className="pointer-events-auto max-h-[calc(100dvh-6rem)] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-card border border-transparent bg-fd-card shadow-ring transition-[opacity,translate] duration-200 ease-out motion-reduce:transition-opacity starting:translate-y-2 starting:opacity-0"
      >
        <h2
          id={headingId}
          className="px-4 py-3 text-sm font-semibold text-balance"
        >
          {m.docs_community_panel_heading()}
        </h2>
        <ul className="border-t border-fd-border p-1">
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
                <Mark className="size-4 shrink-0 text-fd-primary" />
                {label}{" "}
                <span className="ms-auto flex items-center font-normal text-fd-muted-foreground">
                  {id === "discord" && online !== null ? (
                    <span className="flex items-center gap-1.5 tabular-nums">
                      <span
                        aria-hidden
                        className="size-2 rounded-full bg-online"
                      />
                      {m.docs_community_panel_online({ count: online })}
                    </span>
                  ) : (
                    <ArrowUpRight aria-hidden className="size-4 shrink-0" />
                  )}
                </span>
                <span className="sr-only"> {m.docs_opens_in_new_tab()}</span>
              </TextLink>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

type ReadingZone = "top" | "mid" | "end";

const TOP_ZONE_PX = 96;
const END_ZONE_RATIO = 0.8;

const labelZoneClass = {
  top: "in-data-[zone=top]:grid-cols-[1fr] in-data-[zone=top]:opacity-100",
  end: "in-data-[zone=end]:grid-cols-[1fr] in-data-[zone=end]:opacity-100",
} as const;

function TriggerLabel({
  zone,
  children,
}: {
  zone: keyof typeof labelZoneClass;
  children?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity] duration-300 ease-out motion-reduce:transition-opacity",
        labelZoneClass[zone],
      )}
    >
      <span className="min-w-0 overflow-hidden">
        {children === undefined ? (
          <span className="block w-1.5" />
        ) : (
          <span className="block ps-1.5 pe-0.5 text-sm font-medium whitespace-nowrap">
            {children}
          </span>
        )}
      </span>
    </span>
  );
}

function readingZone(): ReadingZone {
  const max = document.documentElement.scrollHeight - innerHeight;
  if (max <= 0 || scrollY < TOP_ZONE_PX) return "top";
  return scrollY / max >= END_ZONE_RATIO ? "end" : "mid";
}

function subscribeToScroll(onChange: () => void) {
  addEventListener("scroll", onChange, { passive: true });
  addEventListener("resize", onChange);
  return () => {
    removeEventListener("scroll", onChange);
    removeEventListener("resize", onChange);
  };
}

function useReadingZone() {
  return useSyncExternalStore(subscribeToScroll, readingZone, () => "top");
}

function useDiscordOnline(open: boolean) {
  return useQuery({ ...discordOnlineQuery, enabled: open }).data ?? null;
}
