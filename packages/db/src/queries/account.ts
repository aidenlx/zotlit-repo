import type { ZoteroDatabase } from "#client/database.ts";

import { logLibrary } from "@zotlit/shared/logging";

import { settings } from "./sql/queries.gen.ts";

export interface ZoteroUserIdentity {
  userID: number | null;
  localUserKey: string | null;
  username: string | null;
}

export interface ZoteroDatabaseIdentity {
  userID: number | null;
  localUserKey: string | null;
  serverID: string | null;
}

export function getZoteroIdentity(db: ZoteroDatabase): ZoteroUserIdentity {
  return zoteroIdentityOf(db.all(settings({ setting: "account" })));
}

interface Setting {
  readonly key: string | null;
  readonly value: unknown;
}

const valueOf = (rows: readonly Setting[], key: string): unknown =>
  rows.find((row) => row.key === key)?.value;

function textOf(rows: readonly Setting[], key: string): string | null {
  const value = valueOf(rows, key);
  return typeof value === "string" && value !== "" ? value : null;
}

export function zoteroIdentityOf(rows: readonly Setting[]): ZoteroUserIdentity {
  const resolvedUserID = parseUserID(valueOf(rows, "userID"));
  const localUserKey = textOf(rows, "localUserKey");
  if (resolvedUserID == null && localUserKey == null)
    logLibrary({
      level: "warn",
      category: ["zotlit", "db", "account"],
      message:
        "Zotero database carries neither userID nor localUserKey; personal-library items have no Item URI to build",
    });
  return {
    userID: resolvedUserID,
    localUserKey,
    username: textOf(rows, "username"),
  };
}

export function getAccountUserID(db: ZoteroDatabase): number | null {
  return parseUserID(
    valueOf(db.all(settings({ setting: "account" })), "userID"),
  );
}

function parseUserID(raw: unknown): number | null {
  const userID = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(userID) && userID > 0 ? userID : null;
}

export function getZoteroDatabaseIdentity(
  db: ZoteroDatabase,
): ZoteroDatabaseIdentity {
  const { userID, localUserKey } = getZoteroIdentity(db);
  return {
    userID,
    localUserKey,
    serverID: textOf(db.all(settings({ setting: "localAPI" })), "serverID"),
  };
}
