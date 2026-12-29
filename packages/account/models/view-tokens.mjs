const ENDED = {
  reuse:
    "ZotLit Cloud signed out this vault to protect your account, because its sign-in was also used from another place.",
  list: "This vault was signed out from your account page.",
  cred: "This vault was signed out because the password of your account changed.",
  unknown: "This vault is signed out of ZotLit Cloud.",
};
const rowA = (v) =>
  v.row === "out"
    ? v.notice === "ended"
      ? `'${ENDED[v.told]} Sign in again.' [Sign in] [Manage account]`
      : "'The sign-in page opens in your browser.' [Sign in] [Use a code]"
    : v.row === "loading"
      ? "'Loading your account' [Sign out]"
      : v.row === "read"
        ? "Signed in as {name} ({email}) [Check again] [Manage account] [Sign out]"
        : ({
            connection:
              "Signed in + 'Cannot connect to ZotLit Cloud. Check your internet connection.' [Check again]",
            unavailable:
              "Signed in + 'ZotLit Cloud is not available now. Try again at HH:MM.' [Check again off until then]",
            tooMany:
              "Signed in + 'Too many requests. Try again at HH:MM.' [Check again off until then]",
            updateRequired:
              "Signed in + 'Update ZotLit to use your account.' [Check again off]",
            other:
              "Signed in + 'ZotLit could not load your account. Check again.' [Check again]",
          }[v.warning] ?? `Signed in + ${v.warning}`);
export const title =
  "Token refresh and the account read (vault A, with vault B beside it)";
export const state = (v) => ({
  "Vault A": rowA(v),
  "Vault B": v.rowB === "ended" ? "signed out by the cloud" : "Signed in",
});
export const step = (a, f, t) => {
  const M = {
    YouCheckAgain:
      f.row === "warn" &&
      (f.warning === "tooMany" || f.warning === "unavailable")
        ? "you press Check again [after the wait]"
        : "you open the settings or press Check again",
    YouSignInAgain: "you sign in again",
    YouCancelSignInOrItFails: "you cancel a sign-in, or it fails",
    Restart: "Obsidian starts again",
    RestartSignedOut: "Obsidian starts again",
    FirstRead: null,
    SecondRead: null,
    MeAnswered:
      t.row === "read"
        ? "the account read answers 200"
        : t.row === "out"
          ? "the second account read answers 401"
          : t.row === "warn"
            ? ({
                tooMany: "the account read answers 429",
                unavailable: "the account read answers 503",
                updateRequired: "the account read answers 426",
                other: "the account read answers 403 or another error",
                connection: "no answer",
              }[t.warning] ?? "the account read answers")
            : "the account read answers 401: one forced refresh",
    NoAnswer: "no answer (15 s)",
    RefreshNotSent:
      "the account host does not answer: no refresh token is sent",
    TokenAnswered:
      t.row === "out"
        ? "the refresh answers invalid_grant"
        : t.row === "warn"
          ? "the refresh answers 429"
          : "the refresh answers",
    TokenAnswerLost: "the refresh answer is lost",
    WindowEnds: null,
    NetworkFails: null,
    NetworkIsBack: null,
    ServerHangs: null,
    ServerAnswersAgain: null,
    ApiUnavailable: null,
    ApiAvailableAgain: null,
    OneStray401: null,
    RetryTimePasses: "the wait ends",
    AccessTokenAExpires: null,
    AccessTokenBExpires: null,
    CredentialsChangeElsewhere:
      "a reset or change with 'Sign out everywhere else', or a delete, on the site",
    SignOutAllVaults: "'Sign out all vaults' on the account page",
    BReads: "vault B reads its account",
    YouSignOut: "you sign out",
    Done: null,
  };
  return a in M ? M[a] : a;
};
