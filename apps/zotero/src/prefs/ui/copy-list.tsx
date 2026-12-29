import type { FluentMessage } from "#lib/l10n.ts";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";

import { fluent } from "./fluent.ts";
import { Icon } from "./icon.tsx";

const COPIED_MS = 2000;

export function CopyList({ children }: { children: ComponentChildren }) {
  return (
    <dl className="zt:-mt-0.75 zt:grid zt:grid-cols-[max-content_minmax(0,1fr)_auto] zt:items-center zt:gap-x-4 zt:gap-y-1.5">
      {children}
    </dl>
  );
}

export function CopyItem({
  label,
  before,
  value,
  after,
  copyLabel,
  copiedLabel,
  onCopy,
}: {
  label: FluentMessage;
  /** `before` and `after` are shown, but not copied. */
  before?: string;
  value: string | undefined;
  after?: string;
  /** The message must set `title`: the button shows only an icon. */
  copyLabel: FluentMessage;
  copiedLabel: FluentMessage;
  onCopy: (value: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <>
      <dt className="zt:text-muted-foreground" {...fluent(label)} />
      <dd className="zt:min-w-0 zt:font-mono zt:text-md zt:break-words zt:select-text">
        <span className="zt:text-muted-foreground">{before}</span>
        <span className="zt:font-semibold">{value}</span>
        <span className="zt:text-muted-foreground">{after}</span>
      </dd>
      <dd className="zt:flex zt:items-center">
        <button
          type="button"
          className="zt:flex zt:h-6 zt:w-8 zt:items-center zt:justify-center zt:p-0"
          disabled={value === undefined}
          onClick={() => {
            if (value === undefined) return;
            onCopy(value);
            setCopied(true);
          }}
          {...fluent(copyLabel)}
        >
          <span className={copied ? "zt:text-success" : undefined}>
            <Icon name={copied ? "copied" : "copy"} className="zt:size-3.5" />
          </span>
        </button>
        <span role="status" className="zt:sr-only">
          {copied && <span {...fluent(copiedLabel)} />}
        </span>
      </dd>
    </>
  );
}
