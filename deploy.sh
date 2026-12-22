#!/usr/bin/env bash
# Copy the committed viewer to a server. Usage: ./deploy.sh <host> [folder=rt_viewer]   (then there: ./serve.sh <projects_root>)
# A viewer that is running there keeps running the old version until it is restarted; its page says so.
set -euo pipefail
host=$1; dir=${2:-rt_viewer}
cd "$(dirname "$0")"
git archive --format=tar HEAD | ssh "$host" "mkdir -p ~/$dir && tar --warning=no-timestamp -x -C ~/$dir && chmod +x ~/$dir/*.sh"
echo "copied v$(git show HEAD:VERSION) ($(git rev-parse --short HEAD)) to $host:~/$dir"
