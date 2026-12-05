import { AUTH_PATH, CONSENT_PATH, SIGN_IN_PATH } from "./auth.ts";

export interface SignInAnswer {
  readonly email: string;
  readonly password: string;
  readonly consent?: boolean;
}

export async function completeSignIn(
  authorizeUrl: string | URL,
  { email, password, consent = true }: SignInAnswer,
): Promise<URL> {
  const { origin } = new URL(authorizeUrl);
  const cookies = new Map<string, string>();
  const visit = async (url: URL, body?: object): Promise<URL> => {
    const response = await fetch(url, {
      redirect: "manual",
      method: body ? "POST" : "GET",
      headers: {
        cookie: [...cookies]
          .map(([name, value]) => `${name}=${value}`)
          .join("; "),
        ...(body ? { "content-type": "application/json", origin } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const at = pair.indexOf("=");
      cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const location =
      response.headers.get("location") ??
      (
        (await response.json().catch(() => undefined)) as
          | { url?: string }
          | undefined
      )?.url;
    if (!location)
      throw new Error(
        `${url.pathname} answered ${response.status} with no next step.`,
      );
    return new URL(location, origin);
  };

  let next = await visit(new URL(authorizeUrl));
  if (next.origin === origin && next.pathname === SIGN_IN_PATH)
    next = await visit(new URL(`${AUTH_PATH}/sign-in/email`, origin), {
      email,
      password,
      oauth_query: next.search.slice(1),
    });
  if (next.origin === origin && next.pathname === CONSENT_PATH)
    next = await visit(new URL(`${AUTH_PATH}/oauth2/consent`, origin), {
      accept: consent,
      oauth_query: next.search.slice(1),
    });
  return next;
}

export interface CodeAnswer {
  readonly email: string;
  readonly password: string;
  readonly approve?: boolean;
}

export async function answerCode(
  accountOrigin: string,
  userCode: string,
  { email, password, approve = true }: CodeAnswer,
): Promise<void> {
  const cookies: string[] = [];
  const send = async (route: string, body?: object) => {
    const url = new URL(route, accountOrigin);
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        cookie: cookies.join("; "),
        ...(body ? { "content-type": "application/json" } : {}),
        origin: accountOrigin,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    for (const cookie of response.headers.getSetCookie())
      cookies.push(cookie.split(";")[0] ?? "");
    if (!response.ok)
      throw new Error(`${url.pathname} answered ${response.status}.`);
  };
  await send(`${AUTH_PATH}/sign-in/email`, { email, password });
  await send(
    `${AUTH_PATH}/device?${new URLSearchParams({ user_code: userCode }).toString()}`,
  );
  await send(`${AUTH_PATH}/device/${approve ? "approve" : "deny"}`, {
    userCode,
  });
}
