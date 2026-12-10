import { Redacted } from "effect";

export type Credential = Redacted.Redacted<string>;

export type CommandEnv = Readonly<Record<string, string | Credential>>;

export function releaseRepoToken(): Credential | undefined {
  const token = Redacted.make(process.env.RELEASE_REPO_TOKEN ?? "");
  return Redacted.value(token) === "" ? undefined : token;
}

export function githubTokenConfig(
  token: Credential,
): Record<string, Credential> {
  const basic = Buffer.from(`x-access-token:${Redacted.value(token)}`).toString(
    "base64",
  );
  return {
    "http.https://github.com/.extraheader": Redacted.make(
      `AUTHORIZATION: basic ${basic}`,
    ),
  };
}

export function processEnv(env: CommandEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...Object.fromEntries(
      Object.entries(env).map(([name, value]) => [
        name,
        Redacted.isRedacted(value) ? Redacted.value(value) : value,
      ]),
    ),
  };
}
