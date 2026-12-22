#!/usr/bin/env bash
# Run the viewer on a server for a limited time, reachable from other machines of a trusted network, with an access key.
# Usage: ./serve.sh <projects_root> [hours=36] [port=8765]      stop earlier: kill $(cat serve.pid)
# Prints the time it stops by itself. Open http://<server>:<port>/?key=<key> once; the browser then keeps the key, which is
# made on the first start and kept in ~/.rtviewer/key (delete that file for a new one).
# PY: the Python to use (default ~/venvs/sionna_weber3/bin/python); GPU: the card (default 0); RTV_RTFLOW: default ~/rtflow.
set -eu
root=$(cd "$1" && pwd); hours=${2:-36}; port=${3:-8765}
cd "$(dirname "$0")"; mkdir -p ~/.rtviewer
PY=${PY:-$HOME/venvs/sionna_weber3/bin/python}
[ -s ~/.rtviewer/key ] || (umask 077; tr -dc A-Za-z0-9 < /dev/urandom | head -c 24 > ~/.rtviewer/key)
if [ -s serve.pid ] && kill -0 "$(cat serve.pid)" 2> /dev/null; then echo "already running (pid $(cat serve.pid), $(cat serve.until)); stop it first"; exit 1; fi
export CUDA_VISIBLE_DEVICES=${GPU:-0} OMP_NUM_THREADS=8 OPENBLAS_NUM_THREADS=8 MKL_NUM_THREADS=8 RTV_RTFLOW=${RTV_RTFLOW:-$HOME/rtflow}
secs=$(awk "BEGIN { print int($hours * 3600) }")
setsid nohup timeout -k 60 "$secs" "$PY" -s server.py --projects-root "$root" --host 0.0.0.0 --port "$port" \
  --key-file ~/.rtviewer/key > serve.log 2>&1 < /dev/null &
echo $! > serve.pid
echo "v$(cat VERSION) started $(date), stops $(date -d "+$secs seconds")" | tee serve.until
