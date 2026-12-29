import type { FluentMessage } from "#lib/l10n.ts";
import { Redacted } from "effect";

import type { StorageAddress } from "./file-sync.ts";

export interface PhoneValue {
  readonly id: "url" | "username" | "password";
  readonly label: FluentMessage;
  readonly copyLabel: FluentMessage;
  readonly value: string | undefined;
  readonly before?: string;
  readonly after?: string;
}

/**
 * Zotero for iOS and Android show the scheme before the URL field and
 * "/zotero/" after it. When the field also has a scheme, they read "https" as
 * the host.
 */
export function phoneValues({
  address: { scheme, url },
  username,
  password,
}: {
  address: StorageAddress;
  username: string;
  password: Redacted.Redacted<string> | undefined;
}): readonly PhoneValue[] {
  return [
    {
      id: "url",
      label: { id: "zotlit-pane-phone-url" },
      copyLabel: { id: "zotlit-pane-phone-copy-url" },
      before: `${scheme}://`,
      value: url,
      after: "/zotero/",
    },
    {
      id: "username",
      label: { id: "zotlit-pane-phone-username" },
      copyLabel: { id: "zotlit-pane-phone-copy-username" },
      value: username,
    },
    {
      id: "password",
      label: { id: "zotlit-pane-phone-password" },
      copyLabel: { id: "zotlit-pane-phone-copy-password" },
      value: password && Redacted.value(password),
    },
  ];
}
