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
    budget: 0,
    measures:
      "CORS preflights of the first sync: the desktop Worker root sends each request through the request port to the send function of the host, and the global fetch of the gate sends one OPTIONS before each request that it gets",
  },
  "desktop, first sync, other methods": {
    budget: 0,
    measures:
      "Requests of the first sync with a method that is not GET or OPTIONS, such as HEAD or POST: the desktop Worker root, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "desktop, changed sync, GET": {
    budget: 12,
    measures:
      "GET requests of a sync after the change set: the desktop Worker root, 100 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "desktop, changed sync, OPTIONS": {
    budget: 0,
    measures:
      "CORS preflights of a sync after the change set: the desktop Worker root sends each request through the request port to the send function of the host, and the global fetch of the gate sends one OPTIONS before each request that it gets",
  },
  "desktop, changed sync, other methods": {
    budget: 0,
    measures:
      "Requests of a sync after the change set with a method that is not GET or OPTIONS, such as HEAD or POST: the desktop Worker root, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "desktop, no-change sync, GET": {
    budget: 5,
    measures:
      "GET requests of a sync with no change: the desktop Worker root, 100 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "desktop, no-change sync, OPTIONS": {
    budget: 0,
    measures:
      "CORS preflights of a sync with no change: the desktop Worker root sends each request through the request port to the send function of the host, and the global fetch of the gate sends one OPTIONS before each request that it gets",
  },
  "desktop, no-change sync, other methods": {
    budget: 0,
    measures:
      "Requests of a sync with no change with a method that is not GET or OPTIONS, such as HEAD or POST: the desktop Worker root, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "desktop, requests in flight at most": {
    budget: 4,
    measures:
      "The most Web API requests that the desktop Worker root has open at one time in the three syncs above",
  },
  "desktop, rate-limited sync, GET": {
    budget: 6,
    measures:
      "GET requests of a sync with no change in which the fake Zotero Web API answers the key and the group list with Backoff on a 200, and the first request of the group list with a 429 and Retry-After: the desktop Worker root, 100 objects in one request, on the workload small@2#1/scattered-edits. A request is sent again only after the 429",
  },
  "desktop, rate-limited sync, OPTIONS": {
    budget: 0,
    measures:
      "CORS preflights of the rate-limited sync: the desktop Worker root sends each request through the request port to the send function of the host, and the global fetch of the gate sends one OPTIONS before each request that it gets",
  },
  "desktop, rate-limited sync, other methods": {
    budget: 0,
    measures:
      "Requests of the rate-limited sync with a method that is not GET or OPTIONS, such as HEAD or POST: the desktop Worker root, on the workload small@2#1/scattered-edits",
  },
  "desktop, rate-limited sync, requests in a wait": {
    budget: 0,
    measures:
      "Requests of the four syncs that reach the fake Zotero Web API before the end of a wait that an earlier answer asked for (the seconds of Backoff, and of Retry-After on a 429): the desktop Worker root, with the fake timers of Vitest, so no wait is real",
  },
  "Mobile, first sync, GET": {
    budget: 129,
    measures:
      "GET requests of the first sync: the Mobile Worker root, 50 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, first sync, OPTIONS": {
    budget: 0,
    measures:
      "CORS preflights of the first sync: the Mobile Worker root sends each request through the request port to the send function of the host, and the global fetch of the gate sends one OPTIONS before each request that it gets",
  },
  "Mobile, first sync, other methods": {
    budget: 0,
    measures:
      "Requests of the first sync with a method that is not GET or OPTIONS, such as HEAD or POST: the Mobile Worker root, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, changed sync, GET": {
    budget: 12,
    measures:
      "GET requests of a sync after the change set: the Mobile Worker root, 50 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, changed sync, OPTIONS": {
    budget: 0,
    measures:
      "CORS preflights of a sync after the change set: the Mobile Worker root sends each request through the request port to the send function of the host, and the global fetch of the gate sends one OPTIONS before each request that it gets",
  },
  "Mobile, changed sync, other methods": {
    budget: 0,
    measures:
      "Requests of a sync after the change set with a method that is not GET or OPTIONS, such as HEAD or POST: the Mobile Worker root, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, no-change sync, GET": {
    budget: 5,
    measures:
      "GET requests of a sync with no change: the Mobile Worker root, 50 objects in one request, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, no-change sync, OPTIONS": {
    budget: 0,
    measures:
      "CORS preflights of a sync with no change: the Mobile Worker root sends each request through the request port to the send function of the host, and the global fetch of the gate sends one OPTIONS before each request that it gets",
  },
  "Mobile, no-change sync, other methods": {
    budget: 0,
    measures:
      "Requests of a sync with no change with a method that is not GET or OPTIONS, such as HEAD or POST: the Mobile Worker root, on the workload small@2#1/scattered-edits of the fake Zotero Web API at 64 MiB",
  },
  "Mobile, requests in flight at most": {
    budget: 4,
    measures:
      "The most Web API requests that the Mobile Worker root has open at one time in the three syncs above",
  },
  "Mobile, rate-limited sync, GET": {
    budget: 6,
    measures:
      "GET requests of a sync with no change in which the fake Zotero Web API answers the key and the group list with Backoff on a 200, and the first request of the group list with a 429 and Retry-After: the Mobile Worker root, 50 objects in one request, on the workload small@2#1/scattered-edits. A request is sent again only after the 429",
  },
  "Mobile, rate-limited sync, OPTIONS": {
    budget: 0,
    measures:
      "CORS preflights of the rate-limited sync: the Mobile Worker root sends each request through the request port to the send function of the host, and the global fetch of the gate sends one OPTIONS before each request that it gets",
  },
  "Mobile, rate-limited sync, other methods": {
    budget: 0,
    measures:
      "Requests of the rate-limited sync with a method that is not GET or OPTIONS, such as HEAD or POST: the Mobile Worker root, on the workload small@2#1/scattered-edits",
  },
  "Mobile, rate-limited sync, requests in a wait": {
    budget: 0,
    measures:
      "Requests of the four syncs that reach the fake Zotero Web API before the end of a wait that an earlier answer asked for (the seconds of Backoff, and of Retry-After on a 429): the Mobile Worker root, with the fake timers of Vitest, so no wait is real",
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
  "stream reports the committed version each 10 minutes, 2 h, syncs": {
    budget: 1,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: an active user, the stream subscribed, and a topicUpdated each 10 minutes with the version that the replica committed",
  },
  "stream reports the committed version each 10 minutes, 2 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 2 hours of TestClock: an active user, the stream subscribed, and a topicUpdated each 10 minutes with the version that the replica committed",
  },
  "stream reports the committed version each 10 minutes, 6 h, syncs": {
    budget: 1,
    measures:
      "Syncs that LibrarySource starts in 6 hours of TestClock: an active user, the stream subscribed, and a topicUpdated each 10 minutes with the version that the replica committed",
  },
  "stream reports the committed version each 10 minutes, 6 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 6 hours of TestClock: an active user, the stream subscribed, and a topicUpdated each 10 minutes with the version that the replica committed",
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
    budget: 16,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock: an active user, the stream subscribed, a change each 10 minutes, and each sync fails",
  },
  "change each 10 minutes, each sync fails, 2 h, connections": {
    budget: 1,
    measures:
      "Connections to the Zotero stream in 2 hours of TestClock: an active user, the stream subscribed, a change each 10 minutes, and each sync fails",
  },
  "change each 10 minutes, each sync fails, 6 h, syncs": {
    budget: 44,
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
  "stream closes 60 s after each subscription, 2 h, commands on one connection at most":
    {
      budget: 1,
      measures:
        "The most commands that LibrarySource sends on one connection to the Zotero stream in 2 hours of TestClock: an active user, and the network closes the stream 60 s after each subscription",
    },
  "stream closes 60 s after each subscription, 6 h, commands on one connection at most":
    {
      budget: 1,
      measures:
        "The most commands that LibrarySource sends on one connection to the Zotero stream in 6 hours of TestClock: an active user, and the network closes the stream 60 s after each subscription",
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
  "a change during Sync now, 2 h, syncs after Sync now": {
    budget: 1,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock after a Sync now that runs for 1 minute while the stream reports a change: an active user and the stream subscribed",
  },
  "3 changes during one long Sync now, 2 h, syncs after Sync now": {
    budget: 1,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock after a Sync now that runs for 3 minutes while the stream reports a change each minute: an active user and the stream subscribed",
  },
  "a change during Sync now, each sync fails, 2 h, syncs after Sync now": {
    budget: 4,
    measures:
      "Syncs that LibrarySource starts in 2 hours of TestClock after a Sync now that runs for 1 minute while the stream reports a change, and each sync fails: an active user and the stream subscribed",
  },
} as const satisfies Readonly<Record<string, BudgetRow>>;

export type Quantity = keyof typeof REQUEST_BUDGET;
