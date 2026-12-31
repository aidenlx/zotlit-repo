/** @jsxImportSource preact */
import type { ReaderHost } from "#/core/host.ts";
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { useChrome } from "#/core/chrome/model.ts";

export function Icon(props: { readonly name: string }): JSX.Element {
  return <HostIcon host={useChrome().host} name={props.name} />;
}

export function HostIcon(props: {
  readonly host: ReaderHost;
  readonly name: string;
}): JSX.Element {
  const { host, name } = props;
  const element = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    target.replaceChildren();
    host.icon(target, name);
  }, [host, name]);
  return (
    <span
      ref={element}
      aria-hidden="true"
      className="zpr:inline-flex zpr:items-center zpr:justify-center"
    />
  );
}
