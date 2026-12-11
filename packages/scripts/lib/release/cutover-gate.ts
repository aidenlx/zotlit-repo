export const DOCS_DEPLOY_WORKFLOW = ".github/workflows/docs-deploy.yml";
export const PRODUCTION_MANIFEST = "https://zotlit.com/site-manifest.json";
export const MANIFEST_TIMEOUT_MS = 10_000;

export interface DocsDeployWorkflow {
  readonly onStable: boolean;
  readonly onNext: boolean;
}

export interface ManifestSource {
  readonly url?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export const removesDocsDeploy = ({ onStable, onNext }: DocsDeployWorkflow) =>
  onStable && !onNext;

async function manifestProblem({
  url = PRODUCTION_MANIFEST,
  fetch: fetchManifest = fetch,
  timeoutMs = MANIFEST_TIMEOUT_MS,
}: ManifestSource): Promise<string | undefined> {
  let manifest: unknown;
  try {
    const response = await fetchManifest(url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) return `answers ${response.status}`;
    try {
      manifest = await response.json();
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") throw error;
      return "answers 200 with no JSON";
    }
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError")
      return `gave no answer in ${timeoutMs / 1000} s`;
    return `could not be read (${error instanceof Error ? error.message : String(error)})`;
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
  workflow: DocsDeployWorkflow,
  source: ManifestSource = {},
): Promise<string | undefined> {
  if (!removesDocsDeploy(workflow)) return undefined;
  const problem = await manifestProblem(source);
  return problem === undefined
    ? undefined
    : `promote: this promotion removes ${DOCS_DEPLOY_WORKFLOW} from stable, which still deploys zotlit.com, and ${source.url ?? PRODUCTION_MANIFEST} ${problem}, so zotlit.com is not served from stable of zotlit-site yet. Do the production cutover C6 first (queue/c6-zotlit-com-cutover.md of ZotLit Home). Promote again when the manifest answers 200 with site.branch "stable".`;
}
