# iOS Reader journeys

`pnpm --filter @zotlit/e2e ios-reader src/ios-reader/<area>.ios.e2e.ts -t "<case>"` runs a case of the journeys of the ZotLit Reader core in a Capacitor app on an iOS simulator, with real touches from XCUITest. The journeys need a Mac with Xcode and the iOS runtime of its SDK (`xcodebuild -downloadPlatform iOS`), so they run outside `pnpm e2e`, CI and the nightly runs. `ZOTLIT_IOS_READER_DEVICE=ipad` selects the iPad.

A run waits for the Simulator Slot, which `pnpm device-slot status` shows. It then holds one simulator and one XCUITest session, which all test files share.

## Write a journey

Name the file `<area>.ios.e2e.ts` and import from [ios-reader.ts](ios-reader.ts). `openPdf` takes the path of a Fixture PDF under `packages/scripts/lib/fixture/assets` and loads the page again, so call it first in each test.

```ts
await openPdf("sandve-2013/sandve-2013.pdf");
const word = await wordBox("Ten Simple Rules for", "Simple");
const events = await longPress(center(word));
const text = await inReader(({ reader }) => {
  const selected = reader.textSelection!.get();
  return selected === "adjusting" ? selected : selected?.text;
}, undefined);
```

- **Points and boxes** are CSS pixels of the page. Compare the box of a selection with `wordBox`, because the same text can stand on another line. Read a box again after a scroll or a zoom.
- **Events:** each gesture returns the touch, pointer and selection events that the page got during it. A touch keeps its `id` from `touchstart` to `touchend` or `touchcancel`. To find a fault that comes only sometimes, repeat the gesture in one test and check the events of each time.
- **A removed element:** when the page removes the element where a touch started, `document` gets no `touchmove` and no `touchend` of that touch.
- **Errors** that the Reader reports or the page throws fail the test. `openPdf` drops the errors of the PDF before it, so open one PDF in a test.
- **Native selection handles:** the page gets `touchstart` for a drag of an iOS selection handle, and no move or end, also on a page without the Reader.
- **Pinch:** XCUITest starts the fingers of an enlarging pinch almost together, so the Reader reaches less than the given scale. Read the scale from `reader.state`.
- **A gesture that XCUITest cannot perform** ends the session, and each later test fails with its reason.

## A failed test

The evidence directory that the run prints has a screenshot and `<test>.events.json` with each touch, pointer and selection event of the page. `xcodebuild-driver.log` has each gesture.

## What a run reuses

`~/Library/Caches/zotlit-ios-reader` keeps the Capacitor frameworks and one build of [app/](app) for each state of its sources and of Xcode. The simulators `ZotLit Reader iPhone` and `ZotLit Reader iPad` belong to this tool. To start from nothing, delete the cache folder and these two simulators. A change of the Reader or of [page/](page) needs no new build of the app.
