import asyncio
import contextlib
import fcntl
import io
import json
import os
import sys

import ios_page
from PIL import Image, ImageChops
from pymobiledevice3.cli.webinspector import webinspector_service
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.remote.core_device.app_service import AppServiceService
from pymobiledevice3.remote.core_device.hid_service import TouchscreenContact, touch_session
from pymobiledevice3.remote.core_device.orientation_service import OrientationService
from pymobiledevice3.remote.userspace_tunnel import establish_userspace_rsd
from pymobiledevice3.services.accessibilityaudit import AccessibilityAudit, Direction
from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
from pymobiledevice3.services.dvt.instruments.process_control import ProcessControl
from pymobiledevice3.services.dvt.instruments.screenshot import Screenshot
from pymobiledevice3.services.house_arrest import DOCUMENTS_ROOT, HouseArrestService

# The touch protocol counts each axis from 0 to 65535.
TOUCH_RANGE = 65535
HIGHLIGHT_CONTRAST = 24
HIGHLIGHT_SECONDS = 0.4
COLOR_DISTANCE = 40
CELL_PIXELS = 6
MOST_REPEATS = 3
# Each element takes about 80 ms, and a page of a PDF has some hundred.
MOST_ELEMENTS = 240
REPORT_SECONDS = 1 / 60
INSPECTOR_SECONDS = 60
CLOSE_SECONDS = 5
LINE_BYTES = 2**28
ENDS_WITH_ITS_SCRIPT = {"eval"}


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
    return largest_area(ImageChops.difference(plain, marked).convert("L").point(lambda v: 255 if v > HIGHLIGHT_CONTRAST else 0))


def box_of_color(image, color):
    near = [channel.point(lambda v, want=want: 255 if abs(v - want) <= COLOR_DISTANCE else 0) for channel, want in zip(image.split(), color)]
    return largest_area(ImageChops.darker(ImageChops.darker(near[0], near[1]), near[2]))


def largest_area(mask):
    small = mask.resize((mask.width // CELL_PIXELS, mask.height // CELL_PIXELS), Image.Resampling.BOX).point(lambda v: 255 if v else 0)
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


def on_panel(x: float, y: float, angle: int):
    """The touchscreen counts from the top left corner of the upright device, whatever the direction of the screen."""
    turned = {0: (x, y), 90: (1 - y, x), -90: (y, 1 - x), 180: (1 - x, 1 - y)}[angle]
    return [round(min(max(each, 0), 1) * TOUCH_RANGE) for each in turned]


def place_at(points, ms: float):
    for (start, *a), (end, *b) in zip(points, points[1:]):
        if ms < end:
            share = max(ms - start, 0) / (end - start)
            return [p + (q - p) * share for p, q in zip(a, b)]
    return points[-1][1:]


async def touch(screen, fingers, angle: int) -> None:
    begin = asyncio.get_running_loop().time()
    down = dict(enumerate(fingers))
    while down:
        ms = (asyncio.get_running_loop().time() - begin) * 1000
        contacts = []
        for identity, points in list(down.items()):
            if ms < points[0][0]:
                continue
            lifts = ms >= points[-1][0]
            contacts.append(TouchscreenContact(identity, *on_panel(*place_at(points, ms), angle), not lifts))
            if lifts:
                del down[identity]
        # iOS ends a touch that sends no reports, so a finger that rests repeats its report.
        if contacts:
            await screen.send_multitouch(contacts)
        await asyncio.sleep(REPORT_SECONDS)


def contains(box, x: float, y: float) -> bool:
    left, top, right, bottom = box
    return left <= x < right and top <= y < bottom


async def find(rsd, job, shot, finger):
    async with AccessibilityAudit(rsd) as inspector:
        await inspector.set_show_visuals(False)
        nth = job.get("nth")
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
            raise RuntimeError("the screen has no element that iOS can read. After a change of the native interface, run relaunch.mjs")
        matches = [identifier for name, identifier in found if name == job.get("name")]
        answer = {"elements": [{"name": name} for name in names], "matches": len(matches), "cut": cut, "touched": False}
        if job["do"] == "list" or len(matches) < abs(nth or 1) or (nth is None and len(matches) > 1):
            return answer
        place = nth if nth is not None and nth < 0 else (nth or 1) - 1
        (left, top, right, bottom), size = await box_of(inspector, await shot(), matches[place])
        # The page scrolls back when the inspector ends, so the touch comes before that.
        x, y = (left + right) / 2 / size[0], (top + bottom) / 2 / size[1]
        if not contains(job["page"], x, y) or any(contains(zone, x, y) for zone in job["zones"]):
            return {**answer, "refused": [x, y]}
        await touch(await finger(), [[[0, x, y], [job["hold"], x, y]]], job["angle"])
        return {**answer, "touched": True}


async def turn(rsd, steps: int):
    async with OrientationService(rsd) as device:
        for _ in range(steps):
            await device.rotate("left")


class Phone:
    def __init__(self, udid: str):
        self.udid = udid
        self.stack = contextlib.AsyncExitStack()
        self.opened = {}
        self.page_stack = None

    async def once(self, name: str, open_it):
        if name not in self.opened:
            self.opened[name] = await open_it()
        return self.opened[name]

    async def rsd(self):
        return await self.once("rsd", lambda: establish_userspace_rsd(self.udid))

    async def finger(self):
        rsd = await self.rsd()
        return await self.once("finger", lambda: self.stack.enter_async_context(touch_session(rsd)))

    async def dvt(self):
        rsd = await self.rsd()
        return await self.once("dvt", lambda: self.stack.enter_async_context(DvtProvider(rsd)))

    async def shot(self):
        dvt = await self.dvt()
        return await self.once("shot", lambda: self.stack.enter_async_context(Screenshot(dvt)))

    async def files(self):
        async def documents():
            lockdown = await create_using_usbmux(serial=self.udid)
            return await self.stack.enter_async_context(await HouseArrestService.create(lockdown, ios_page.BUNDLE, documents_only=True))

        return await self.once("files", documents)

    async def page(self):
        if self.page_stack is None:
            self.page_stack = contextlib.AsyncExitStack()
            lock = await asyncio.to_thread(ios_page.take_device, self.udid, INSPECTOR_SECONDS)
            self.page_stack.callback(lock.close)
            inspector = await self.page_stack.enter_async_context(webinspector_service(await create_using_usbmux(serial=self.udid)))
            self.session = await ios_page.attach(inspector)
        return self.session

    async def leave_page(self):
        stack, self.page_stack = self.page_stack, None
        if stack:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(stack.aclose(), CLOSE_SECONDS)

    async def eval(self, code: str, seconds: float):
        """A reload gives a new page, so a session that gave no answer is closed, and the next job attaches again."""
        try:
            limit = seconds + 3 * ios_page.CALL_SECONDS + len(ios_page.parts(code))
            answer = await asyncio.wait_for(self.settle(code, seconds), limit)
        except LookupError as error:
            answer = ios_page.EXIT_NO_ANSWER, str(error)
        except TimeoutError:
            answer = ios_page.EXIT_NO_ANSWER, f"NO ANSWER: the inspector did not reply in {limit:.0f} s"
        except BaseException:
            await self.leave_page()
            raise
        if answer[0] not in (0, ios_page.EXIT_ERROR):
            await self.leave_page()
        return {"code": answer[0], "line": answer[1]}

    async def settle(self, code: str, seconds: float):
        return await ios_page.settle(await self.page(), code, seconds)

    async def push(self, files):
        service = await self.files()
        for local, remote in files:
            target = DOCUMENTS_ROOT + "/" + remote
            await service.makedirs(os.path.dirname(target))
            with open(local, "rb") as file:
                await service.set_file_contents(target, file.read())

    async def launch(self, bundle: str, kill: bool):
        if kill:
            await self.leave_page()
        # `developer dvt launch` takes the output of the app, and the main thread of Obsidian was once found stuck in a print() to it.
        async with AppServiceService(await self.rsd()) as apps:
            await apps.launch_application(bundle, kill_existing=kill)

    async def pid(self, bundle: str):
        async with ProcessControl(await self.dvt()) as processes:
            return await processes.process_identifier_for_bundle_identifier(bundle)

    async def do(self, job):
        match job["do"]:
            case "eval":
                return await self.eval(job["code"], job["seconds"])
            case "touch":
                return await touch(await self.finger(), job["fingers"], job["angle"])
            case "shot":
                with open(job["path"], "wb") as file:
                    return file.write(await (await self.shot()).get_screenshot())
            case "find-color":
                image = Image.open(io.BytesIO(await (await self.shot()).get_screenshot())).convert("RGB")
                box = box_of_color(image, job["color"])
                return box and [edge / image.size[index % 2] for index, edge in enumerate(box)]
            case "turn":
                return await turn(await self.rsd(), job["steps"])
            case "push":
                return await self.push(job["files"])
            case "launch":
                return await self.launch(job["bundle"], job["kill"])
            case "pid":
                return await self.pid(job["bundle"])
            case _:
                return await find(await self.rsd(), job, self.shot, self.finger)


async def main() -> None:
    udid, path, owner, token = sys.argv[1:]
    lock = open(path + ".lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return
    phone = Phone(udid)
    turn_of = {"page": asyncio.Lock(), "screen": asyncio.Lock()}

    async def answer_to(job):
        try:
            async with turn_of["page" if job["do"] == "eval" else "screen"]:
                return {"value": await phone.do(job)}
        except Exception as error:
            return {"error": str(error) or repr(error)}

    async def serve(reader, writer):
        job = json.loads(await reader.readline())
        work = asyncio.create_task(answer_to(job))
        gone = asyncio.create_task(reader.read())
        if job["do"] in ENDS_WITH_ITS_SCRIPT:
            gone.add_done_callback(lambda _: work.cancel())
        with contextlib.suppress(asyncio.CancelledError, ConnectionError):
            writer.write(json.dumps(await work).encode() + b"\n")
            await writer.drain()
        gone.cancel()
        writer.close()

    server = await asyncio.start_unix_server(serve, path, limit=LINE_BYTES)
    async with server, phone.stack:
        while holds(owner, token):
            await asyncio.sleep(1)
        await phone.leave_page()


def holds(owner: str, token: str) -> bool:
    try:
        with open(owner) as file:
            return json.load(file)["token"] == token
    except (OSError, ValueError):
        return False


asyncio.run(main())
