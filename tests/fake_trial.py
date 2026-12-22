"""Stands in for the engine's trial server (`cli.py trial --serve`) where there is no GPU: it reads one JSON request per line
and answers each with the same stored instant, a run in the format of still scenes. FAKE_TRIAL_RUN names that run; a job
called "broken" is answered with an error, one called "leaves" ends the process without an answer."""
import json
import os
import sys

print("a library that prints to stdout", flush=True)
for line in sys.stdin:
    ask = json.loads(line)
    if ask["job"]["name"] == "leaves":
        sys.exit("no memory left on the GPU")
    ok = {"ok": True, "seconds": 2.5, "run": os.environ["FAKE_TRIAL_RUN"], "missing_share": 0.012, "warnings": []}
    print(json.dumps({"id": ask["id"], **({"ok": False, "error": "station N stands inside a building"} if ask["job"]["name"] == "broken" else ok)}), flush=True)
