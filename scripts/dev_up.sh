#!/usr/bin/env bash
# Start the Ops Room stack natively: relate serve, context service, three agents.
#
# Usage:
#   scripts/dev_up.sh            # full stack (needs LLM_API_KEY and LLM_MODEL in .env)
#   scripts/dev_up.sh --no-agents  # relate + context service only
#
# Serves a working copy (data/work/opsroom) so the committed store stays pristine.
# Ctrl-C stops everything.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a
export DO_NOT_TRACK=1
: "${RELATE_PW:=demo}" "${RELATE_HTTP:=7474}" "${RELATE_BOLT:=7687}" "${CONTEXT_PORT:=8000}"
export RELATE_PW RELATE_URL="http://127.0.0.1:${RELATE_HTTP}" CONTEXT_URL="http://127.0.0.1:${CONTEXT_PORT}"

[ -x bin/relate ] || { echo "missing bin/relate (see README)"; exit 1; }
for port in "$RELATE_HTTP" "$RELATE_BOLT" "$CONTEXT_PORT"; do
  if lsof -nP -iTCP@127.0.0.1:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "port $port is already in use (another Ops Room stack?):"; lsof -nP -iTCP@127.0.0.1:"$port" -sTCP:LISTEN | tail -n +2
    exit 1
  fi
done
[ -d data/opsroom ] || uv run python seed/seed.py
rm -rf data/work && mkdir -p data/work && cp -R data/opsroom data/work/opsroom

pids=()
# Stop the real servers, not just their log prefixers; hard-kill anything still up after 3 s.
cleanup() {
  trap - EXIT INT TERM
  kill "${pids[@]}" 2>/dev/null || true
  for _ in $(seq 30); do kill -0 "${pids[@]}" 2>/dev/null || break; sleep 0.1; done
  kill -9 "${pids[@]}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM
prefix() { sed -u "s/^/[$1] /"; }

# `cmd > >(prefix x) &` (not `cmd | prefix x &`) so that $! is the server's pid, not sed's.
bin/relate serve -d data/work/opsroom --http "$RELATE_HTTP" --bolt "$RELATE_BOLT" \
  --auth "relate:${RELATE_PW}" > >(prefix relate) 2>&1 &
pids+=($!)
for _ in $(seq 50); do curl -s --max-time 2 -o /dev/null "$RELATE_URL" && break; sleep 0.1; done

uv run uvicorn context_service.app:app --port "$CONTEXT_PORT" --log-level warning --timeout-graceful-shutdown 2 > >(prefix context) 2>&1 &
pids+=($!)
for _ in $(seq 50); do curl -sf --max-time 2 -o /dev/null "$CONTEXT_URL/healthz" && break; sleep 0.2; done
echo "context service up on $CONTEXT_URL"

if [ "${1:-}" != "--no-agents" ]; then
  : "${LLM_API_KEY:?set LLM_API_KEY in .env}" "${LLM_MODEL:?set LLM_MODEL in .env}"
  for role in aircraft crew passenger; do
    ROLE=$role uv run python -m agents.loop 2>&1 &
    pids+=($!)
  done
fi
wait
