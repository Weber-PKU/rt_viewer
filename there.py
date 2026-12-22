"""What a server does for the viewer: say which engine and site it has, take a job file, run commands of its engine.

computers.py sends this file over ssh, and the server's own Python 3 runs it from there; nothing else is needed or left behind.
`ask` comes with it as JSON, so that no name and no path ever becomes part of a shell line:

    remote, site    the folder below the home that holds engine and site, and the name of the site's folder; "" if the viewer has no site
    file            {path, text}: a job file, by its place in the site; or null
    commands        [{words, folder}]: words for `sim`; if a folder is named and is not there, the command is left out (answer null)

It prints one line of JSON: engine, site (which commits are there, null: none), interface, and answers: [{code, out, err}].
"""
import json
import os
import re
import subprocess


def read(*path):
    try:
        with open(os.path.join(*path), encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return None


def main(ask):
    base = os.path.join(os.path.expanduser("~"), ask["remote"])
    engine, site = os.path.join(base, "sionna-rt-weber"), os.path.join(base, ask["site"])
    number = re.search(r"^INTERFACE = (\d+)", read(engine, "src/sionna/rt/sim/data/exportspec.py") or "", re.M)
    out = {"engine": read(engine, "CODE_VERSION"), "site": read(site, "SITE_VERSION") if ask["site"] else None, "interface": int(number[1]) if number else None, "answers": []}
    if ask.get("file"):
        path = os.path.join(site, ask["file"]["path"])
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + ".new", "w", encoding="utf-8") as f:
            f.write(ask["file"]["text"])
        os.replace(path + ".new", path)
    for c in ask["commands"]:
        if number is None or c.get("folder") and not os.path.isdir(os.path.expanduser(c["folder"])):
            out["answers"].append(None)
            continue
        r = subprocess.run([os.path.join(engine, "scripts", "sim")] + c["words"], cwd=site if os.path.isdir(site) else base, stdin=subprocess.DEVNULL,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out["answers"].append({"code": r.returncode, "out": r.stdout.decode("utf-8", "replace"), "err": r.stderr.decode("utf-8", "replace")[-4000:]})
    print("\n" + json.dumps(out), flush=True)


main(ask)  # noqa: F821  (given by computers.py)
