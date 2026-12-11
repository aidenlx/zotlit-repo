import { $ } from "zx";

import type { ChangelogEntry, Messages } from "./prepare.ts";
import { changelogText } from "./prepare.ts";

export async function siteChangelog({
  siteDir,
  branch,
  version,
  productMessages,
}: {
  siteDir: string;
  branch: string;
  version: string;
  productMessages: Messages;
}): Promise<ChangelogEntry> {
  const site = $({ cwd: siteDir, quiet: true });
  await site`git fetch -q origin ${branch}`;
  const commit = (await site`git rev-parse FETCH_HEAD`).stdout.trim();
  const show = async (path: string) => {
    const shown = await site({
      nothrow: true,
    })`git show ${`${commit}:${path}`}`;
    return shown.exitCode === 0 ? shown.stdout : undefined;
  };
  const page = await show(`content/changelog/${version}.mdx`);
  if (page === undefined) return { kind: "missing", version };
  const siteMessages = await show("messages/en.json");
  if (siteMessages === undefined)
    throw new Error(
      `${branch} of zotlit-site at ${commit.slice(0, 12)} (${siteDir}) has no messages/en.json, so the changelog entry cannot show its docs_ labels. Check that ${siteDir} is a checkout of zotlit-site and that its origin is aidenlx/zotlit-site, then run pnpm release again.`,
    );
  return {
    kind: "entry",
    version,
    text: changelogText(page, {
      ...productMessages,
      ...(JSON.parse(siteMessages) as Messages),
    }),
  };
}
