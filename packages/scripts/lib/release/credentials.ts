import { Redacted } from "effect";

export type Credential = Redacted.Redacted<string>;

/** The token that requests the job's OIDC token, removed from the environment so that no build step inherits it. */
export function takeOidcRequestToken(): Credential | undefined {
  const token = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  delete process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  return token ? Redacted.make(token) : undefined;
}
