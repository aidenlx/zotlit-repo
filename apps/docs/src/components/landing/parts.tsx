import { Pause, Play } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import { TextLink } from "@/components/ui/link.tsx";
import { cn } from "@/lib/cn.ts";
import { m } from "@/paraglide/messages.js";
import { localizeHref } from "@/paraglide/runtime.js";

export const INSTALL_HREF = "/docs/install-zotlit";
export const TUTORIAL_HREF = "/learn";
const FIRST_LESSON_HREF = `${TUTORIAL_HREF}/connect-zotero-to-obsidian`;

export function ActionLink({
  href,
  primary = false,
  children,
}: {
  href: string;
  primary?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      render={<a href={localizeHref(href)} />}
      nativeButton={false}
      variant={primary ? "primary" : "secondary"}
    >
      {children}
    </Button>
  );
}

export function Actions({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex w-full flex-col items-stretch gap-3 sm:w-auto sm:flex-row sm:items-center sm:justify-center",
        className,
      )}
    >
      <ActionLink href={FIRST_LESSON_HREF} primary>
        {m.docs_home_tutorial()}
      </ActionLink>
      <ActionLink href={INSTALL_HREF}>{m.docs_home_install()}</ActionLink>
    </div>
  );
}

export function LessonLink({
  lesson,
  label,
}: {
  lesson: string;
  label: string;
}) {
  return (
    <TextLink
      variant="action"
      href={localizeHref(`${TUTORIAL_HREF}/${lesson}`)}
      className="text-base"
    >
      {label}
      <span aria-hidden>→</span>
    </TextLink>
  );
}

export function LoopToggle({
  paused,
  onToggle,
  pauseLabel,
  playLabel,
  className,
}: {
  paused: boolean;
  onToggle: () => void;
  pauseLabel: string;
  playLabel: string;
  className?: string;
}) {
  const Icon = paused ? Play : Pause;
  return (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      onClick={onToggle}
      aria-label={paused ? playLabel : pauseLabel}
      className={cn("motion-reduce:hidden", className)}
    >
      <Icon aria-hidden strokeWidth={2.25} />
    </Button>
  );
}

export function Highlighter({ children }: { children: ReactNode }) {
  return (
    <span className="highlighter motion-safe:animate-desk-sweep">
      {children}
    </span>
  );
}
