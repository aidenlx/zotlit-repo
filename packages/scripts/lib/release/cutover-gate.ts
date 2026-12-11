export const DOCS_DEPLOY_WORKFLOW = ".github/workflows/docs-deploy.yml";
export const PRODUCTION_MANIFEST = "https://zotlit.com/site-manifest.json";

async function manifestProblem(
  fetchManifest: typeof fetch,
): Promise<string | undefined> {
  let response: Response;
  try {
    response = await fetchManifest(PRODUCTION_MANIFEST);
  } catch (error) {
    return `could not be read (${error instanceof Error ? error.message : String(error)})`;
  }
  if (response.status !== 200) return `answers ${response.status}`;
  let manifest: unknown;
  try {
    manifest = await response.json();
  } catch {
    return "answers 200 with no JSON";
  }
  const branch =
    typeof manifest === "object" && manifest !== null && "site" in manifest
      ? (manifest.site as { branch?: unknown } | null)?.branch
      : undefined;
  return branch === "stable"
    ? undefined
    : `names the site branch ${JSON.stringify(branch ?? null)}, not "stable"`;
}

export async function cutoverRefusal(
  fetchManifest: typeof fetch = fetch,
): Promise<string | undefined> {
  const problem = await manifestProblem(fetchManifest);
  return problem === undefined
    ? undefined
    : `promote: this promotion removes ${DOCS_DEPLOY_WORKFLOW} from stable, which still deploys zotlit.com, and ${PRODUCTION_MANIFEST} ${problem}, so zotlit.com is not served from stable of zotlit-site yet. Do the production cutover C6 first (queue/c6-zotlit-com-cutover.md of ZotLit Home). Promote again when the manifest answers 200 with site.branch "stable".`;
}
