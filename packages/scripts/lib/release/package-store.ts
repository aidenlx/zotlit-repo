import { Redacted } from "effect";
import { readFile } from "node:fs/promises";

import type { Credential } from "./credentials.ts";

export const PACKAGE_STORE = "https://packages.zotlit.com";

export function bundleUrl(
  store: string,
  bundlePackage: string,
  sourceCommit: string,
): string {
  return `${store}/${bundlePackage.split("/").at(-1)}/${sourceCommit}.tgz`;
}

export async function packageStoreToken(): Promise<Credential> {
  const stored = Redacted.make(process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
  const requestToken = Redacted.value(stored);
  if (!requestToken) throw new Error("The job lacks id-token: write.");
  const response = await fetch(
    `${process.env.ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encodeURIComponent(PACKAGE_STORE)}`,
    { headers: { Authorization: `Bearer ${requestToken}` } },
  );
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for the OIDC token.`);
  }
  const { value } = (await response.json()) as { value: string };
  return Redacted.make(value);
}

export async function storeBundle(options: {
  url: string;
  tarball: string;
  token: Credential;
}): Promise<"stored" | "found"> {
  const { url, tarball, token } = options;
  const bytes = await readFile(tarball);
  const { status } = await fetch(url, {
    method: "PUT",
    redirect: "error",
    headers: { Authorization: `Bearer ${Redacted.value(token)}` },
    body: bytes,
  });
  if (status !== 201 && status !== 412) {
    throw new Error(
      `${url} answered ${status} to the upload. The rules of the package store are in workers/packages of zotlit-admin.`,
    );
  }
  const stored = await fetch(url, { redirect: "error" });
  if (!stored.ok) {
    throw new Error(`${url} answered ${stored.status} after the upload.`);
  }
  if (!bytes.equals(Buffer.from(await stored.arrayBuffer()))) {
    throw new Error(
      `${url} holds other bytes than this build, and the package store never replaces a file. Merge a new commit: its run publishes this version from its own address.`,
    );
  }
  return status === 201 ? "stored" : "found";
}
