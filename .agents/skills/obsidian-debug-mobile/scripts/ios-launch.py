import asyncio
import sys

from pymobiledevice3.remote.core_device.app_service import AppServiceService
from pymobiledevice3.remote.userspace_tunnel import establish_userspace_rsd


# `developer dvt launch` takes the output of the app. Obsidian prints a line for each changed file, and its main thread was seen stuck in such a print().
async def main() -> None:
    bundle, existing, *udid = sys.argv[1:]
    rsd = await establish_userspace_rsd(*udid)
    async with AppServiceService(rsd) as apps:
        await apps.launch_application(bundle, kill_existing=existing == "kill")


asyncio.run(main())
