import asyncio
import fcntl
import glob
import json
import os
import subprocess
import sys
import tempfile
import time

from pymobiledevice3.cli.webinspector import webinspector_service
from pymobiledevice3.lockdown import create_using_usbmux

BUNDLE = "md.obsidian"
CALL_SECONDS = 15.0
# The inspector of iOS 18.6 gives no reply to a message above 6 to 9 KB, the lower the more escapes its text has; each text that we tried passed at 5 KB.
MESSAGE_BYTES = 3500
EXIT_ERROR, EXIT_NO_ANSWER, EXIT_RELOADED, EXIT_BUSY, EXIT_NO_HOLD = 1, 2, 3, 4, 5


def runs_inside(holder: int) -> bool:
    table = subprocess.run(["ps", "-A", "-o", "pid=,ppid="], capture_output=True, text=True, check=True).stdout
    parents = dict(tuple(map(int, line.split())) for line in table.splitlines() if line.strip())
    pid = os.getpid()
    for _ in range(64):
        if pid == holder:
            return True
        if pid <= 1:
            return False
        pid = parents.get(pid, 1)
    return False


def held_device() -> str:
    token = os.environ.get("ZOTLIT_DEVICE_SLOT")
    root = os.environ.get("ZOTLIT_DEVICE_DIR") or f"/tmp/zotlit-device-{os.getuid()}"
    for path in glob.glob(os.path.join(root, "*", "slot-0", "owner.json")):
        with open(path) as file:
            owner = json.load(file)
        if owner["token"] != token:
            continue
        if runs_inside(owner["pid"]):
            return path.split(os.sep)[-3]
        print(f"NO HOLD: this call runs outside the command of the hold of pid {owner['pid']} ({owner['command']}). A hold covers only its command and the processes that it starts: put the call in that command, or run it in a hold of its own with pnpm device-slot run")
        raise SystemExit(EXIT_NO_HOLD)
    print("NO HOLD: take the Device Slot first; pnpm device-slot --help tells how")
    raise SystemExit(EXIT_NO_HOLD)


def take_device(udid: str, wait: float):
    # One lock per iPhone: an evaluation on one phone does not wait for another phone.
    handle = open(os.path.join(tempfile.gettempdir(), f"obsidian-ios-inspector-{udid}.lock"), "a+")
    deadline = time.monotonic() + wait
    while True:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            handle.seek(0)
            handle.truncate()
            handle.write(f"pid {os.getpid()} in {os.getcwd()}\n")
            handle.flush()
            return handle
        except BlockingIOError:
            if time.monotonic() >= deadline:
                handle.seek(0)
                print("DEVICE BUSY", handle.read().strip())
                raise SystemExit(EXIT_BUSY)
            time.sleep(1)


async def evaluate(session, expression: str):
    return await asyncio.wait_for(session.runtime_evaluate(expression, return_by_value=True), CALL_SECONDS)


def message_bytes(expression: str) -> int:
    # The message holds the expression in a Runtime.evaluate in a Target.sendMessageToTarget: escaped twice as JSON.
    return len(json.dumps(json.dumps(expression)))


def push(part: str) -> str:
    return "globalThis.__probeSource.push(" + json.dumps(part) + "); 'ok'"


def parts(source: str) -> list[str]:
    found, start = [], 0
    while start < len(source):
        size = min(MESSAGE_BYTES, len(source) - start)
        while (size_bytes := message_bytes(push(source[start : start + size]))) > MESSAGE_BYTES:
            size = max(1, size * MESSAGE_BYTES // size_bytes - 1)
        found.append(source[start : start + size])
        start += size
    return found


def starter(source: str) -> str:
    return (
        "globalThis.__probe = {done:false};"
        "(async () => { try { const v = await (" + source + ");"
        " globalThis.__probe = {done:true, value: typeof v === 'string' ? v : JSON.stringify(v)}; }"
        " catch (e) { globalThis.__probe = {done:true, error: String(e && e.stack || e)}; } })(); 'started'"
    )


async def start(session, source: str) -> None:
    if message_bytes(starter(source)) <= MESSAGE_BYTES:
        await evaluate(session, starter(source))
        return
    await evaluate(session, "globalThis.__probeSource = []; 'ok'")
    for part in parts(source):
        await evaluate(session, push(part))
    joined = 'globalThis.__probeSource.join("")'
    await evaluate(session, starter(f'(() => {{ const s = {joined}; delete globalThis.__probeSource; return (0, eval)("(async () => (" + s + "\\n))()"); }})()'))


async def open_session(inspector, entry):
    session = await inspector.inspector_session(entry.application, entry.page)
    await session.runtime_enable()
    return session


async def app_session(inspector):
    pages = [entry for entry in await inspector.get_open_application_pages(timeout=1) if entry.application.bundle == BUNDLE]
    # Obsidian 1.16 opens windows of its own from the app page: about:blank for a sidebar, and capacitor:// for the settings.
    app_pages = [entry for entry in pages if entry.page.web_url.startswith("capacitor://")]
    candidates = app_pages or pages
    for entry in candidates:
        session = await open_session(inspector, entry)
        if len(candidates) == 1 or await evaluate(session, "window.opener === null"):
            return session, pages
    return None, pages


async def run(udid: str, source: str, timeout: float) -> int:
    lockdown = await create_using_usbmux(serial=udid)
    async with webinspector_service(lockdown) as inspector:
        session, pages = await app_session(inspector)
        if session is None:
            if pages:
                print("NO PAGE: Obsidian shows", len(pages), "pages, and each was opened by another page:", ", ".join(entry.page.web_url for entry in pages))
            else:
                print("NO PAGE: Obsidian is not open on the device")
            return EXIT_NO_ANSWER
        origin = await evaluate(session, "performance.timeOrigin")
        await start(session, source)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            await asyncio.sleep(0.5)
            raw = await evaluate(
                session, "JSON.stringify({probe: globalThis.__probe ?? null, origin: performance.timeOrigin})"
            )
            state = json.loads(raw) if isinstance(raw, str) else raw
            if abs(state["origin"] - origin) > 1000 or state["probe"] is None:
                print("PAGE RELOADED: the page that ran the expression is gone")
                return EXIT_RELOADED
            probe = state["probe"]
            if probe.get("done"):
                await evaluate(session, "delete globalThis.__probe; 'ok'")
                if "value" in probe:
                    print(probe["value"])
                    return 0
                print("ERROR " + probe.get("error", ""))
                return EXIT_ERROR
        print("TIMEOUT after", timeout, "s: the expression is still running in the page")
        return EXIT_NO_ANSWER


def main() -> None:
    udid = held_device()
    source = open(sys.argv[1]).read() if len(sys.argv) > 1 and sys.argv[1] != "-" else sys.stdin.read()
    timeout = float(sys.argv[2]) if len(sys.argv) > 2 else 120.0
    device = take_device(udid, wait=timeout)
    try:
        code = asyncio.run(asyncio.wait_for(run(udid, source, timeout), timeout + 3 * CALL_SECONDS + len(parts(source))))
    except (asyncio.TimeoutError, TimeoutError):
        print("NO ANSWER: the inspector did not reply; the page was replaced, the phone is locked, or Obsidian is in the background")
        code = EXIT_NO_ANSWER
    finally:
        fcntl.flock(device, fcntl.LOCK_UN)
    sys.stdout.flush()
    os._exit(code)


main()
