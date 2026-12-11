# Sidebar reveal

A collapsed sidebar opens from width 0 over an animation, and every End-to-end Run file starts with both sidebars collapsed. A press read while the animation runs measures the element at its old place, outside the window, and fails as `Covered: … (by nothing)` or clicks something else.

- An eval that reveals a sidebar leaf, through `revealLeaf` or `setViewState` on a leaf from `getRightLeaf` / `getLeftLeaf`, or `ensureSideLeaf` with `reveal`, and then presses or clicks inside that leaf, first waits for `await page.stands(el, what)` from the callback context (`src/page-helpers.ts`) on the element it presses. `stands` resolves once no animation runs in the element's workspace split and the element is the one at its own centre.
- `stands` does not scroll. Scroll the element into view first (`el.scrollIntoView({block:'center',behavior:'instant'})`), or an element below the fold never stands.
- Later presses in the same eval need no second wait unless the eval reveals or collapses a sidebar again.

The reviewer checks that the `stands` call names the element that the eval presses, and checks the reveals that `zotlit-tests/no-press-before-stands` does not see: a side leaf found by type (`getLeavesOfType`), `ensureSideLeaf` with options that are not an object literal, and a page callback passed by name.
