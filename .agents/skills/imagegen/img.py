#!/usr/bin/env -S uv run --script --quiet
# /// script
# dependencies = ["pillow"]
# ///
"""Image checks for the imagegen skill. Usage:
  img.py info <file>...              format, mode, size, alpha-0 share, corner alpha
  img.py fit <in> <out> <W> <H>      cover-crop to exactly W x H
  img.py convert <in> <out>          write <out> in the format of its extension
  img.py preview <in> <out> [#hex]   composite a transparent image on a solid colour
"""
import sys
from PIL import Image, ImageOps

cmd, args = sys.argv[1], sys.argv[2:]
if cmd == "info":
    for p in args:
        im = Image.open(p)
        line = f"{p}: {im.format} {im.mode} {im.width}x{im.height}"
        if "A" in im.getbands():
            a = im.getchannel("A")
            zero = a.histogram()[0] / (im.width * im.height)
            corners = [a.getpixel(c) for c in [(0, 0), (im.width - 1, 0), (0, im.height - 1), (im.width - 1, im.height - 1)]]
            line += f" alpha0={zero:.2f} corners={corners}"
        print(line)
elif cmd == "fit":
    ImageOps.fit(Image.open(args[0]), (int(args[2]), int(args[3]))).save(args[1])
elif cmd == "convert":
    im = Image.open(args[0])
    (im.convert("RGB") if args[1].lower().endswith((".jpg", ".jpeg")) else im).save(args[1])
elif cmd == "preview":
    im = Image.open(args[0]).convert("RGBA")
    bg = Image.new("RGBA", im.size, args[2] if len(args) > 2 else "#ff00ff")
    bg.alpha_composite(im)
    bg.convert("RGB").save(args[1])
