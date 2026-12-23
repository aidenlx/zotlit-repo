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
MOST_ELEMENTS = 200
LAST_ELEMENTS = 40
REPORT_SECONDS = 1 / 60


async def elements(inspector, back=False):
    # iOS reports no move to the element that already has the focus, so a timeout is no error here.
    for direction in (Direction.Last, Direction.Next) if back else (Direction.First, Direction.Previous):
        with contextlib.suppress(TimeoutError):
            await inspector.move_focus_and_wait(direction, timeout=1)
    # iOS can report one move twice, so the round ends at the first element and not at the first repeat.
    seen: list[bytes] = []
    repeats = 0
    while repeats < MOST_REPEATS:
        try:
            focus = await inspector.move_focus_and_wait(Direction.Previous if back else Direction.Next)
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
        yield str(await inspector.element_attribute(identifier, "Label") or focus.caption or "")


async def box_of(inspector, shot, name: str, nth: int):
    # iOS gives no position of an element, so the box is where the screen changes when the inspector's highlight goes off. The highlight shows only after the focus moves.
    async def screen():
        return Image.open(io.BytesIO(await shot.get_screenshot())).convert("RGB")

    await inspector.set_show_visuals(True)
    left = abs(nth)
    async for each in elements(inspector, back=nth < 0):
        left -= each == name
        if left == 0:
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
        names = []
        cut = False
        async for name in elements(inspector, back=nth is not None and nth < 0):
            cut = len(names) == MOST_ELEMENTS
            if cut:
                break
            names.append(name)
            if nth is not None and names.count(job["name"]) == abs(nth):
                break
        if cut and nth is None:
            # The notices and the bottom bar of Obsidian come after the content of the page.
            last = []
            async for name in elements(inspector, back=True):
                last.append(name)
                if len(last) == LAST_ELEMENTS:
                    break
            names += reversed(last)
        if not names:
            raise RuntimeError("the screen has no element that iOS can read: unlock the phone and bring Obsidian to the front")
        answer = {"elements": [{"name": name} for name in names], "matches": names.count(job.get("name")), "cut": cut}
        if job["do"] == "list" or answer["matches"] < abs(nth or 1) or (nth is None and answer["matches"] > 1):
            print(json.dumps(answer))
            return
        async with DvtProvider(rsd) as dvt, Screenshot(dvt) as shot:
            box, size = await box_of(inspector, shot, job["name"], nth or 1)
        # The page scrolls back when the inspector ends, so the touch comes before that.
        left, top, right, bottom = box
        await touch(rsd, (left + right) / 2 / size[0], (top + bottom) / 2 / size[1], job["hold"] / 1000)
    print(json.dumps({**answer, "box": box}))


asyncio.run(main())
