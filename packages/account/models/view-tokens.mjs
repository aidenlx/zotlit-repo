const rowA = (v) =>
  v.row === "out"
    ? v.notice === "ended"
      ? "'ZotLit signed you out of this vault. Sign in again.' [Sign in]"
      : v.notice === "connLost"
        ? "'ZotLit lost the connection and could not keep you signed in. Sign in again.' [Sign in]"
        : "'The sign-in page opens in your browser.' [Sign in] [Use a code]"
    : v.row === "loading"
      ? "'Loading your account' [Sign out]"
      : v.row === "read"
        ? "Signed in as {name} ({email}) [Check again] [Manage account] [Sign out]"
        : ({
            connection: "Signed in + 'No connection.' [Check again]",
            unavailable:
              "Signed in + 'ZotLit Cloud is not available now. Try again at HH:MM.' [Check again off until then]",
            tooMany:
              "Signed in + 'Too many requests. Try again at HH:MM.' [Check again off until then]",
            updateRequired:
              "Signed in + 'Update ZotLit to use your account.' [Check again off]",
            other:
              "Signed in + 'ZotLit could not load your account.' [Check again]",
          }[v.warning] ?? `Signed in + ${v.warning}`);
export const title =
  "Token refresh and the account read (vault A, with vault B beside it)";
export const state = (v) => ({
  "Vault A": rowA(v),
  "Vault B":
    v.rowB === "ended"
      ? "'ZotLit signed you out of this vault. Sign in again.' [Sign in]"
      : "Signed in",
});
export const step = (a, f, t) => {
  const M = {
    YouCheckAgain:
      f.row === "warn" &&
      (f.warning === "tooMany" || f.warning === "unavailable")
        ? "you press Check again [after the wait]"
        : "you open the settings or press Check again",
    YouSignInAgain: "you sign in again",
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
    RefreshNotSent: "the plugin is offline: no refresh is sent",
    TokenAnswered:
      t.row === "out"
        ? "the refresh answers invalid_grant"
        : t.row === "warn"
          ? "the refresh answers 429"
          : "the refresh answers",
    TokenAnswerLost: "the refresh answer is lost",
    HalfWindowPasses:
      t.row === "out"
        ? "5 s pass with no answer: the plugin drops its copy"
        : null,
    WindowEnds:
      t.row === "out"
        ? "10 s pass with no answer: the plugin drops its copy"
        : null,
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
