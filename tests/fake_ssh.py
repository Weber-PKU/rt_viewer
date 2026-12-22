"""Stands in for ssh: "the server" is the folder FAKE_SERVER on this computer, which is then the home. What the viewer sends is run as the
server's Python would run it, with the real engine; what the engine's scripts send goes to a shell here (the shell calls this with
--shell). Every call is noted in a file of its own in calls/ there: on Windows two programs that append to one file at once lose lines.
The names "away", "bare" and "slow" are servers that cannot be reached, have no Python, and take their time."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

HOME = Path(os.environ["FAKE_SERVER"])
(HOME / "calls").mkdir(exist_ok=True)
(HOME / f"calls/{time.time_ns()}_{os.getpid()}.json").write_text(json.dumps(sys.argv[1:]), encoding="utf-8")
if sys.argv[1] == "--shell":
    sys.exit(subprocess.run([sys.argv[2], "-c", " ".join(sys.argv[4:])], cwd=HOME, env={**os.environ, "HOME": HOME.as_posix()}).returncode)
name = sys.argv[sys.argv.index("--") + 1]
if name == "away":
    print("ssh: connect to host away port 22: Connection timed out", file=sys.stderr)
    sys.exit(255)
if name == "bare":
    print("bash: python3: command not found", file=sys.stderr)
    sys.exit(127)
if name == "slow":
    time.sleep(3)
os.environ.update(HOME=str(HOME), USERPROFILE=str(HOME))
os.environ.pop("RT_SITE_ROOT", None)
real = subprocess.run


def run(words, **how):
    """Windows cannot run the shell script scripts/sim; the engine it stands for is the one in RTV_ENGINE."""
    return real([sys.executable, "-s", str(Path(os.environ["RTV_ENGINE_HERE"]) / "cli.py"), *words[1:]], **how)


subprocess.run = run
print("Welcome to a server that greets everybody")
ask = json.loads(sys.stdin.readline())
exec(ask["program"])
