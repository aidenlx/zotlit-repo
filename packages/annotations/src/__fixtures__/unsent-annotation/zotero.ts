import type {
  ServerCopy,
  Unit,
  UnitFields,
  UnitValue,
} from "#core/unsent-annotation/model.ts";

import { unitsOf, valueOf } from "#core/unsent-annotation/model.ts";

export const UNITS = ["mark", "color", "comment", "tag:t"] as const;

interface WriteRecord {
  key: string;
  unit: Unit;
  value: UnitValue;
  at: number;
}

interface SaveRequest {
  version: number;
  fields: UnitFields;
  trashed?: boolean;
}

type Answer =
  | { kind: "saved"; item: ServerCopy; before: ServerCopy | null }
  | { kind: "deleted"; version: number; before: ServerCopy }
  | { kind: "stale" }
  | { kind: "refused" };

/** The version rules of zotero-dataserver: `checkJSONObjectVersion` in model/API.inc.php, `checkSingleObjectWriteVersion` in controllers/ApiController.php. */
export class ZoteroModel {
  version = 10;
  now = 0;
  writable = true;
  readonly items = new Map<string, ServerCopy>();
  readonly deletions = new Map<string, number>();
  readonly writes: WriteRecord[] = [];

  save(key: string, request: SaveRequest): Answer {
    return this.writable ? this.#save(key, request) : { kind: "refused" };
  }

  delete(key: string, version: number): Answer {
    return this.writable ? this.#delete(key, version) : { kind: "refused" };
  }

  saveOnComputer(key: string, fields: UnitFields, trashed?: boolean): void {
    this.#save(key, {
      version: this.items.get(key)?.version ?? 0,
      fields,
      trashed,
    });
  }

  deleteOnComputer(key: string): void {
    this.#delete(key, this.items.get(key)!.version);
  }

  live(key: string): ServerCopy | null {
    const item = this.items.get(key);
    return item && !item.trashed ? item : null;
  }

  #save(key: string, { version, fields, trashed }: SaveRequest): Answer {
    const before = this.items.get(key) ?? null;
    if (before ? before.version > version : version > 0)
      return { kind: "stale" };
    const item: ServerCopy = {
      version: ++this.version,
      fields: { ...before?.fields, ...fields },
      trashed: trashed ?? before?.trashed ?? false,
    };
    this.items.set(key, item);
    this.deletions.delete(key);
    for (const unit of before ? unitsOf(fields) : UNITS)
      this.writes.push({
        key,
        unit,
        value: valueOf(fields, unit),
        at: this.now,
      });
    return { kind: "saved", item, before };
  }

  #delete(key: string, version: number): Answer {
    const before = this.items.get(key);
    if (!before || before.version > version) return { kind: "stale" };
    this.items.delete(key);
    this.deletions.set(key, ++this.version);
    return { kind: "deleted", version: this.version, before };
  }
}
