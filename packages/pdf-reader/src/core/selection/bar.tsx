/** @jsxImportSource preact */
import type { ReaderHost } from "#/core/host.ts";
import type { JSX } from "preact";
import { render } from "preact";
import { useState } from "preact/hooks";

import { HostIcon } from "#/core/chrome/controls.tsx";

interface BarActions {
  copy(): Promise<void>;
  more(button: HTMLElement): void;
}

function BarButton(props: {
  readonly host: ReaderHost;
  readonly icon: string;
  readonly label: string;
  readonly part: string;
  readonly onClick: (button: HTMLButtonElement) => void;
}): JSX.Element {
  const { host, icon, label, part, onClick } = props;
  return (
    <button
      type="button"
      data-zpr-control=""
      data-zpr-part={part}
      aria-label={label}
      onClick={(event) => onClick(event.currentTarget)}
      className="zpr:inline-flex zpr:size-11 zpr:items-center zpr:justify-center zpr:rounded-icon zpr:text-icon zpr:cursor-(--cursor,default) zpr:hover:bg-hover zpr:hover:text-icon-hover"
    >
      <HostIcon host={host} name={icon} />
    </button>
  );
}

function SelectionBar(props: {
  readonly host: ReaderHost;
  readonly actions: BarActions;
}): JSX.Element {
  const { host, actions } = props;
  const [copied, setCopied] = useState(false);
  return (
    <div className="zpr:flex zpr:rounded-md zpr:border zpr:border-border zpr:bg-popup zpr:shadow-md">
      <BarButton
        host={host}
        icon={copied ? "lucide-check" : "lucide-copy"}
        label={host.t("pdf_reader_copy")}
        part="selection-copy"
        onClick={() => {
          void actions.copy().then(() => setCopied(true));
        }}
      />
      <BarButton
        host={host}
        icon="lucide-more-vertical"
        label={host.t("pdf_reader_embed_more_options")}
        part="selection-more"
        onClick={(button) => actions.more(button)}
      />
    </div>
  );
}

export function renderBar(
  element: HTMLElement,
  host: ReaderHost,
  actions: BarActions | null,
): void {
  render(actions && <SelectionBar host={host} actions={actions} />, element);
}
