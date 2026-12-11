import { cx } from "class-variance-authority";
import { Effect } from "effect";
import type { TFile } from "obsidian";
import { Platform } from "obsidian";

import type { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { Notifier } from "#notifier.ts";
import { Vault } from "#obsidian-vault.ts";

export function downloadFile(data: Blob, filename: string): void {
  const url = URL.createObjectURL(data);

  const link = createEl("a");
  link.href = url;
  link.download = filename;
  link.classList.add(cx("zt:hidden"));

  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  URL.revokeObjectURL(url);
}

function numbered(filename: string, n: number): string {
  if (n === 0) return filename;
  const dot = filename.lastIndexOf(".");
  return dot > 0
    ? `${filename.slice(0, dot)} ${n}${filename.slice(dot)}`
    : `${filename} ${n}`;
}

function createUnderFreeName(
  vault: Vault["Service"],
  filename: string,
  bytes: ArrayBuffer,
): Effect.Effect<TFile, VaultError> {
  const attempt = (n: number): Effect.Effect<TFile, VaultError> =>
    vault
      .createBinary(numbered(filename, n), bytes)
      .pipe(Effect.catchTag("FileExists", () => attempt(n + 1)));
  return attempt(0);
}

export const saveFile = Effect.fn("saveFile")(function* (
  data: Blob,
  filename: string,
) {
  if (!Platform.isMobile) return downloadFile(data, filename);
  const bytes = yield* Effect.promise(() => data.arrayBuffer());
  const vault = yield* Vault;
  const file = yield* createUnderFreeName(vault, filename, bytes);
  yield* (yield* Notifier).show(
    m.notice_file_saved_in_vault({ file: file.path }),
  );
});

export function exportTimestamp(epochMs: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(epochMs);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}${part("month")}${part("day")}-${part("hour")}${part("minute")}${part("second")}`;
}
