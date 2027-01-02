import { setTimeout as sleep } from "node:timers/promises";

/** GitHub answers 404 here while the release is a draft. */
export function releaseFileUrl(
  repository: string,
  tag: string,
  file: string,
): string {
  return `https://github.com/${repository}/releases/download/${tag}/${file}`;
}

export async function waitForFile(
  url: string,
  {
    attempts,
    everyMs,
    stopped,
  }: { attempts: number; everyMs: number; stopped: string },
): Promise<Headers> {
  for (let attempt = 1; ; attempt++) {
    const answer = await fetch(url, { method: "HEAD" }).then(
      ({ ok, status, headers }) => (ok ? headers : `HTTP ${status}`),
      (error: unknown) => String(error),
    );
    if (typeof answer !== "string") return answer;
    if (attempt === attempts)
      throw new Error(`${url} answers ${answer}. ${stopped}`);
    await sleep(everyMs);
  }
}
