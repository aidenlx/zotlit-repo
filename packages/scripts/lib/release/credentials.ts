import { Redacted } from "effect";

export type Credential = Redacted.Redacted<string>;

export type CommandEnv = Readonly<Record<string, string | Credential>>;

export function takeReleaseRepoToken(): Credential | undefined {
  const stored = Redacted.make(process.env.RELEASE_REPO_TOKEN);
  // zotlit-check-disable-next-line secret-at-source -- removes the variable, so that no child process inherits it
  delete process.env.RELEASE_REPO_TOKEN;
  const token = Redacted.value(stored);
  return token ? Redacted.make(token) : undefined;
}

export function takeOidcRequestToken(): Credential | undefined {
  const stored = Redacted.make(process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
  // zotlit-check-disable-next-line secret-at-source -- removes the variable, so that no child process inherits it
  delete process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const token = Redacted.value(stored);
  return token ? Redacted.make(token) : undefined;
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
