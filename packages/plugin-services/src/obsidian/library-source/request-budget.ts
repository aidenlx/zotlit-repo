// The budget of the requests that ZotLit sends to the Zotero Web API and of the
// connections that it opens to the Zotero stream. `pnpm check:requests` measures
// each row and fails when a measured value is higher or lower than its budget. To
// change a budget, set the row to the measured value in the pull request that
// changes the code, and give the reason in that pull request.
//
// The OPTIONS rows model a browser Worker in Node. A Run Container counted 59
// OPTIONS for 60 GET in a first sync of 5,000 items. The Worker roots send through
// fetch; when they send through requestUrl (branch perf/web-api-request-url), the
// OPTIONS rows go to 0.

export interface BudgetRow {
  readonly budget: number;
  readonly measures: string;
}

export const REQUEST_BUDGET = {
  "desktop, first sync, GET": {
    budget: 81,
    measures:
      "GET requests of the first sync: the desktop Worker root, 100 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "desktop, first sync, OPTIONS": {
    budget: 81,
    measures:
      "CORS preflights of the first sync: the desktop Worker root sends through fetch, and a browser Worker sends one OPTIONS for each address with no entry in its preflight cache",
  },
  "desktop, changed sync, GET": {
    budget: 12,
    measures:
      "GET requests of a sync after the change set: the desktop Worker root, 100 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "desktop, changed sync, OPTIONS": {
    budget: 10,
    measures:
      "CORS preflights of a sync after the change set: the desktop Worker root sends through fetch, and a browser Worker sends one OPTIONS for each address with no entry in its preflight cache",
  },
  "desktop, no-change sync, GET": {
    budget: 5,
    measures:
      "GET requests of a sync with no change: the desktop Worker root, 100 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "desktop, no-change sync, OPTIONS": {
    budget: 1,
    measures:
      "CORS preflights of a sync with no change: the desktop Worker root sends through fetch, and a browser Worker sends one OPTIONS for each address with no entry in its preflight cache",
  },
  "desktop, requests in flight at most": {
    budget: 4,
    measures:
      "The most Web API requests that the desktop Worker root has open at one time in the three syncs above",
  },
  "Mobile, first sync, GET": {
    budget: 129,
    measures:
      "GET requests of the first sync: the Mobile Worker root, 50 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, first sync, OPTIONS": {
    budget: 129,
    measures:
      "CORS preflights of the first sync: the Mobile Worker root sends through fetch, and a browser Worker sends one OPTIONS for each address with no entry in its preflight cache",
  },
  "Mobile, changed sync, GET": {
    budget: 12,
    measures:
      "GET requests of a sync after the change set: the Mobile Worker root, 50 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, changed sync, OPTIONS": {
    budget: 10,
    measures:
      "CORS preflights of a sync after the change set: the Mobile Worker root sends through fetch, and a browser Worker sends one OPTIONS for each address with no entry in its preflight cache",
  },
  "Mobile, no-change sync, GET": {
    budget: 5,
    measures:
      "GET requests of a sync with no change: the Mobile Worker root, 50 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, no-change sync, OPTIONS": {
    budget: 1,
    measures:
      "CORS preflights of a sync with no change: the Mobile Worker root sends through fetch, and a browser Worker sends one OPTIONS for each address with no entry in its preflight cache",
  },
  "Mobile, requests in flight at most": {
    budget: 4,
    measures:
      "The most Web API requests that the Mobile Worker root has open at one time in the three syncs above",
  },
  "quiet stream, 2 h, syncs": {
    budget: 1,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: an active user, the stream subscribed and no change",
  },
  "quiet stream, 2 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 2 hours of TestClock: an active user, the stream subscribed and no change",
  },
  "quiet stream, 6 h, syncs": {
    budget: 1,
    measures:
      "Syncs that LibrarySource starts in 6 hours of TestClock: an active user, the stream subscribed and no change",
  },
  "quiet stream, 6 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 6 hours of TestClock: an active user, the stream subscribed and no change",
  },
  "no stream, 2 h, syncs": {
    budget: 3,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: an active user and no stream (the 60-minute timer)",
  },
  "no stream, 6 h, syncs": {
    budget: 7,
    measures:
      "Syncs that LibrarySource starts in 6 hours of TestClock: an active user and no stream (the 60-minute timer)",
  },
  "no stream, each sync fails, 2 h, syncs": {
    budget: 6,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: an active user, no stream, and each sync fails",
  },
  "no stream, each sync fails, 6 h, syncs": {
    budget: 14,
    measures:
      "Syncs that LibrarySource starts in 6 hours of TestClock: an active user, no stream, and each sync fails",
  },
  "stream refuses the key, each sync fails, 2 h, syncs": {
    budget: 8,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: an active user, the stream closes each subscription with 4403, and each sync fails",
  },
  "stream refuses the key, each sync fails, 2 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 2 hours of TestClock: an active user, the stream closes each subscription with 4403, and each sync fails",
  },
  "stream refuses the key, each sync fails, 6 h, syncs": {
    budget: 16,
    measures:
      "Syncs that LibrarySource starts in 6 hours of TestClock: an active user, the stream closes each subscription with 4403, and each sync fails",
  },
  "stream refuses the key, each sync fails, 6 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 6 hours of TestClock: an active user, the stream closes each subscription with 4403, and each sync fails",
  },
  "change each 10 minutes, each sync fails, 2 h, syncs": {
    budget: 17,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: an active user, the stream subscribed, a change each 10 minutes, and each sync fails",
  },
  "change each 10 minutes, each sync fails, 2 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 2 hours of TestClock: an active user, the stream subscribed, a change each 10 minutes, and each sync fails",
  },
  "change each 10 minutes, each sync fails, 6 h, syncs": {
    budget: 45,
    measures:
      "Syncs that LibrarySource starts in 6 hours of TestClock: an active user, the stream subscribed, a change each 10 minutes, and each sync fails",
  },
  "change each 10 minutes, each sync fails, 6 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 6 hours of TestClock: an active user, the stream subscribed, a change each 10 minutes, and each sync fails",
  },
  "stream closes 60 s after each subscription, 2 h, syncs": {
    budget: 16,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: an active user, and the network closes the stream 60 s after each subscription",
  },
  "stream closes 60 s after each subscription, 2 h, connections": {
    budget: 16,
    measures:
      "Connections to the Zotero stream in 2 hours of TestClock: an active user, and the network closes the stream 60 s after each subscription",
  },
  "stream closes 60 s after each subscription, 6 h, syncs": {
    budget: 38,
    measures:
      "Syncs that LibrarySource starts in 6 hours of TestClock: an active user, and the network closes the stream 60 s after each subscription",
  },
  "stream closes 60 s after each subscription, 6 h, connections": {
    budget: 38,
    measures:
      "Connections to the Zotero stream in 6 hours of TestClock: an active user, and the network closes the stream 60 s after each subscription",
  },
  "inactive user, 2 h, syncs": {
    budget: 2,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: a user with no input, the stream subscribed and a change each 10 minutes",
  },
  "inactive user, 2 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 2 hours of TestClock: a user with no input, the stream subscribed and a change each 10 minutes",
  },
  "inactive user, 6 h, syncs": {
    budget: 2,
    measures:
      "Syncs that LibrarySource starts in 6 hours of TestClock: a user with no input, the stream subscribed and a change each 10 minutes",
  },
  "inactive user, 6 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 6 hours of TestClock: a user with no input, the stream subscribed and a change each 10 minutes",
  },
} as const satisfies Readonly<Record<string, BudgetRow>>;

export type Quantity = keyof typeof REQUEST_BUDGET;
