import { useHydrated } from "@tanstack/react-router";

import { Message } from "#components/message.tsx";
import { cn } from "#lib/cn.ts";
import { formatDayInReaderLocale } from "#lib/shared.ts";
import * as m from "#paraglide/messages.js";

export function DocsLastUpdated({
  day,
  className,
}: {
  day?: string;
  className?: string;
}) {
  const hydrated = useHydrated();
  const label = hydrated && day ? formatDayInReaderLocale(day) : day;
  if (!day) return null;
  return (
    <p className={cn("text-sm text-fd-muted-foreground", className)}>
      <Message
        text={m.docs_last_updated({ date: "{date}" })}
        slots={{
          date: (
            <time dateTime={day} className="whitespace-nowrap">
              {label}
            </time>
          ),
        }}
      />
    </p>
  );
}
