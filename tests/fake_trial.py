"""Stands in for the engine's trial server (`cli.py trial --serve`) where there is no GPU: it reads one JSON request per line
and answers each with the same stored instant, a run in the format of still scenes. FAKE_TRIAL_RUN names that run; a job
called "broken" is answered with an error, one called "leaves" ends the process without an answer, and one called "slow" says that it
is tracing and never comes to an end."""
import json
import os
import sys
import time


def say(line: dict):
    print(json.dumps(line), flush=True)


print("a library that prints to stdout", flush=True)
for line in sys.stdin:
    ask = json.loads(line)
    name = ask["job"]["name"]
    if name == "leaves":
        sys.exit("no memory left on the GPU")
    say({"id": ask["id"], "stage": "loading the scene"})
    if name == "slow":
        say({"id": ask["id"], "stage": "tracing from station N (1 of 3)"})
        time.sleep(600)
    ok = {"ok": True, "seconds": 2.5, "run": os.environ["FAKE_TRIAL_RUN"], "missing_share": 0.012, "warnings": []}
    say({"id": ask["id"], **({"ok": False, "error": "the job broken cannot run:\n  - Station N at 1, 2, 3 m stands inside the building hall: move it. [stations]"} if name == "broken" else ok)})
