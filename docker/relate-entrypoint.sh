#!/bin/sh
# Serve a working copy so the seeded store in the image never changes (same as scripts/dev_up.sh).
set -eu
: "${RELATE_PW:?RELATE_PW must be set}"
rm -rf /data/opsroom
cp -R /seed/opsroom /data/opsroom
# --host 0.0.0.0 so other containers can reach it; Compose publishes the ports on 127.0.0.1 only.
exec relate serve -d /data/opsroom --host 0.0.0.0 --http 7474 --bolt 7687 --auth "relate:${RELATE_PW}"
