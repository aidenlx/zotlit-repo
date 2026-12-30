import { Script } from "node:vm";

import type { PackFailure } from "@zotlit/resource-pack/format.ts";
import { PACK_INDEX_BYTES, parseIndex } from "@zotlit/resource-pack/format.ts";
import { applyObsidianInstall } from "@zotlit/resource-pack/obsidian/install.ts";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";

const failureText = (failure: PackFailure): string =>
  "detail" in failure ? `${failure.kind}: ${failure.detail}` : failure.kind;

export interface PackReport {
  readonly lines: readonly string[];
  readonly failures: readonly string[];
}

export function installedPack(mainJs: string): Uint8Array {
  return new TextEncoder().encode(applyObsidianInstall(mainJs));
}

export async function checkPack(
  mainJs: string,
  pins: PackPins,
): Promise<PackReport> {
  const lines: string[] = [];
  const failures: string[] = [];
  try {
    new Script(mainJs);
  } catch (error) {
    failures.push(
      `main.js is not valid JavaScript: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const installed = installedPack(mainJs);
  const index = parseIndex(installed.subarray(0, PACK_INDEX_BYTES));
  if (!index) {
    return {
      lines,
      failures: [...failures, "main.js does not start with a pack index"],
    };
  }
  for (const { name } of index.entries) {
    if (!Object.hasOwn(pins, name)) {
      failures.push(`Pack Entry "${name}" has no pin`);
    }
  }
  const held = await readsBack(installed, pins);
  return {
    lines: [...lines, ...held.lines],
    failures: [...failures, ...held.failures],
  };
}

const SIZE_DRIFT = 0.05;

export function checkStatedSize(
  mainJs: string,
  mainBytes: number,
): readonly string[] {
  const bytes = Buffer.byteLength(mainJs);
  return Math.abs(bytes - mainBytes) <= mainBytes * SIZE_DRIFT
    ? []
    : [
        `main.js has ${bytes} B, and package.json states ${mainBytes} B: set mainBytes to ${bytes}`,
      ];
}

/** Reads each pinned entry from the installed pack, and reports each that does not read back as its pin. */
export async function readsBack(
  installed: Uint8Array,
  pins: PackPins,
): Promise<PackReport> {
  const lines: string[] = [];
  const failures: string[] = [];
  const read = bytesRange(installed);
  for (const [name, pin] of Object.entries(pins)) {
    const result = await readPackEntry(read, { name, ...pin });
    if (!result.ok) {
      failures.push(
        `Pack Entry "${name}" does not read back as its pin: ${failureText(result.failure)}`,
      );
    } else if ((await sha256Hex(result.bytes)) !== pin.sha256) {
      failures.push(`Pack Entry "${name}" holds other content than its pin`);
    } else {
      lines.push(
        `${name} ${result.bytes.length.toLocaleString("en-US")} B, read back as its pin`,
      );
    }
  }
  return { lines, failures };
}
