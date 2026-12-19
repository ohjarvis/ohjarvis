#!/bin/sh
# OhJarvis — Docker entrypoint
# Checks the data volume, then runs OhJarvis, which fills it on the first start.
set -e

# Everything that is yours lives in /data: your apps and their data, what Jarvis
# remembers, the Claude sign-in, the gallery. Without a volume it would live in
# the container and be lost with it.
if ! awk '$5 == "/data" { found = 1 } END { exit !found }' /proc/self/mountinfo; then
  echo "ERROR: OhJarvis keeps everything that is yours in a volume, and none is mounted at /data."
  echo "       Delete this container and start it again with this line:"
  echo "         docker run -d --name ohjarvis --restart unless-stopped -p 7700:7700 -p 7743:7743 -v ohjarvis:/data charlyrohart/ohjarvis"
  exit 1
fi
if ! [ -w /data ]; then
  echo "ERROR: OhJarvis cannot write to /data (it runs as user $(id -u))."
  echo "       A folder mounted from the host must belong to that user:  chown -R $(id -u):$(id -g) <folder>"
  exit 1
fi

echo "OhJarvis starting..."

# Execute the main command (default: node core/server.js)
exec "$@"
