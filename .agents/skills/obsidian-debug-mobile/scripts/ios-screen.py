import asyncio
import contextlib
import io
import json
import sys

from PIL import Image, ImageChops
from pymobiledevice3.remote.core_device.hid_service import TOUCHSCREEN_STATE_CONTACT, TOUCHSCREEN_STATE_RELEASE, touch_session
from pymobiledevice3.remote.userspace_tunnel import establish_userspace_rsd
from pymobiledevice3.services.accessibilityaudit import AccessibilityAudit, Direction
from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
from pymobiledevice3.services.dvt.instruments.screenshot import Screenshot

# The touch protocol counts each axis from 0 to 65535.
TOUCH_RANGE = 65535
HIGHLIGHT_CONTRAST = 24
HIGHLIGHT_SECONDS = 0.4
CELL_PIXELS = 6
MOST_REPEATS = 3
# Each element takes about 80 ms, and a page of a PDF has some hundred.
MOST_ELEMENTS = 240
REPORT_SECONDS = 1 / 60


async def move(inspector, *directions):
    """Returns the last focus that iOS reports. It reports no move to the element that has the focus, so a timeout is no error."""
    focus = None
    for direction in directions:
        with contextlib.suppress(TimeoutError):
            focus = await inspector.move_focus_and_wait(direction, timeout=1)
    return focus


async def moves(inspector, direction, start=None):
    # iOS can report one move twice, so the round ends at the first element and not at the first repeat.
    seen = []
    if start:
        seen.append(start.element.identifier)
        yield start
    repeats = 0
    while repeats < MOST_REPEATS:
        try:
            focus = await inspector.move_focus_and_wait(direction)
        except TimeoutError:
            return
        identifier = focus.element.identifier
        if len(seen) > 1 and identifier == seen[0]:
            return
        if identifier in seen:
            repeats += 1
            continue
        repeats = 0
        seen.append(identifier)
        yield focus


async def elements(inspector):
    """Returns the elements, and whether they come from the last to the first."""
    # In one page, First works and Next goes round. With the native interface, First does nothing, Next stops at the last element and Previous goes round.
    first = await move(inspector, Direction.First)
    if not first:
        await move(inspector, Direction.Next)
        first = await move(inspector, Direction.First)
    if first:
        return moves(inspector, Direction.Next, first), False
    async for _ in moves(inspector, Direction.Next):
        pass
    # A new page has no focus: then Previous is the move to the last element, and Next has no place to go.
    last = await move(inspector, Direction.Previous, Direction.Next)
    return moves(inspector, Direction.Previous, last), True


async def box_of(inspector, shot, identifier: bytes):
    # iOS gives no position of an element, so the box is where the screen changes when the inspector's highlight goes off. The highlight shows only after the focus moves.
    async def screen():
        return Image.open(io.BytesIO(await shot.get_screenshot())).convert("RGB")

    await inspector.set_show_visuals(True)
    walk, _ = await elements(inspector)
    async for focus in walk:
        if focus.element.identifier == identifier:
            break
    else:
        raise RuntimeError("the element went away before the touch")
    await asyncio.sleep(HIGHLIGHT_SECONDS)
    marked = await screen()
    await inspector.set_show_visuals(False)
    await asyncio.sleep(HIGHLIGHT_SECONDS)
    plain = await screen()
    box = largest_change(plain, marked)
    if box is None:
        raise RuntimeError("the element has no highlight: it is outside the screen")
    return box, marked.size


def largest_change(plain, marked):
    """A blinking caret and the clock change too, so only the largest change counts."""
    change = ImageChops.difference(plain, marked).convert("L").point(lambda v: 255 if v > HIGHLIGHT_CONTRAST else 0)
    small = change.resize((change.width // CELL_PIXELS, change.height // CELL_PIXELS), Image.Resampling.BOX).point(lambda v: 255 if v else 0)
    pixels = small.load()
    best = None
    for y in range(small.height):
        for x in range(small.width):
            if not pixels[x, y]:
                continue
            pixels[x, y] = 0
            left, top, right, bottom = x, y, x, y
            todo = [(x, y)]
            while todo:
                cx, cy = todo.pop()
                left, top, right, bottom = min(left, cx), min(top, cy), max(right, cx), max(bottom, cy)
                for nx in range(max(cx - 1, 0), min(cx + 2, small.width)):
                    for ny in range(max(cy - 1, 0), min(cy + 2, small.height)):
                        if pixels[nx, ny]:
                            pixels[nx, ny] = 0
                            todo.append((nx, ny))
            size = (right - left + 1) * (bottom - top + 1)
            if best is None or size > best[0]:
                best = size, [left * CELL_PIXELS, top * CELL_PIXELS, (right + 1) * CELL_PIXELS, (bottom + 1) * CELL_PIXELS]
    return best and best[1]


async def touch(rsd, x_fraction: float, y_fraction: float, hold: float) -> None:
    if rsd.product_type.startswith("iPad"):
        raise RuntimeError("iOS accepts the touch on an iPad and gives it to no app: use tap() of eval.mjs")
    x = round(x_fraction * TOUCH_RANGE)
    y = round(y_fraction * TOUCH_RANGE)
    async with touch_session(rsd) as screen:
        # iOS ends a touch that sends no reports, so a long press repeats its report as a finger does.
        end = asyncio.get_running_loop().time() + hold
        while True:
            await screen.send_touchscreen(TOUCHSCREEN_STATE_CONTACT, x, y)
            if asyncio.get_running_loop().time() >= end:
                break
            await asyncio.sleep(REPORT_SECONDS)
        await screen.send_touchscreen(TOUCHSCREEN_STATE_RELEASE, x, y)


async def main() -> None:
    udid, job = sys.argv[1], json.loads(sys.argv[2])
    rsd = await establish_userspace_rsd(udid)
    if job["do"] == "touch":
        await touch(rsd, *job["at"], job["hold"] / 1000)
        print(json.dumps({"touched": True}))
        return
    async with AccessibilityAudit(rsd) as inspector:
        await inspector.set_show_visuals(False)
        nth = job["nth"]
        found = []
        walk, back = await elements(inspector)
        async for focus in walk:
            name = str(await inspector.element_attribute(focus.element.identifier, "Label") or focus.caption or "")
            found.append((name, focus.element.identifier))
            cut = len(found) == MOST_ELEMENTS
            if cut or (nth is not None and (nth < 0) == back and [each for each, _ in found].count(job["name"]) == abs(nth)):
                break
        if back:
            found.reverse()
        names = [name for name, _ in found]
        if not names:
            raise RuntimeError("the screen has no element that iOS can read: unlock the phone and bring Obsidian to the front. After a change of the native interface, run relaunch.mjs")
        matches = [identifier for name, identifier in found if name == job.get("name")]
        answer = {"elements": [{"name": name} for name in names], "matches": len(matches), "cut": cut}
        if job["do"] == "list" or len(matches) < abs(nth or 1) or (nth is None and len(matches) > 1):
            print(json.dumps(answer))
            return
        place = nth if nth is not None and nth < 0 else (nth or 1) - 1
        async with DvtProvider(rsd) as dvt, Screenshot(dvt) as shot:
            box, size = await box_of(inspector, shot, matches[place])
        # The page scrolls back when the inspector ends, so the touch comes before that.
        left, top, right, bottom = box
        await touch(rsd, (left + right) / 2 / size[0], (top + bottom) / 2 / size[1], job["hold"] / 1000)
    print(json.dumps({**answer, "box": box}))


asyncio.run(main())
