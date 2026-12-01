"""List the onboarding/tour narration lines whose text mentions Jarvis (their mp3s cannot be edited).
usage: python -X utf8 -I tools/narration-check.py dist-src/index-jctDx1f9.deob.js
"""
import re
import sys

src = open(sys.argv[1], encoding="utf-8", errors="replace").read()
hits = []
total = 0
# narration tables look like:  lines: { intro: "text", ... }
for m in re.finditer(r"lines:\s*\{", src):
    start = m.end()
    depth = 1
    i = start
    while i < len(src) and depth:
        c = src[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        i += 1
    body = src[start : i - 1]
    for k, v in re.findall(r'([\w\-]+):\s*"((?:[^"\\]|\\.)*)"', body):
        total += 1
        if "jarvis" in v.lower():
            hits.append((k, v[:120]))
print("narration lines:", total, "| mention Jarvis:", len(hits))
for k, v in hits:
    print(" ", k, "|", v)
