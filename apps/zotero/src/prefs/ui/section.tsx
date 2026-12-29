import type { FluentMessage } from "#lib/l10n.ts";
import type { ComponentChildren } from "preact";

import { fluent } from "./fluent.ts";

export function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: FluentMessage;
  children: ComponentChildren;
}) {
  return (
    <section
      aria-labelledby={id}
      className="zt:mb-8 zt:flex zt:max-w-[630px] zt:flex-col zt:gap-2"
    >
      <h2 id={id} className="zt:font-semibold" {...fluent(title)} />
      {children}
    </section>
  );
}
