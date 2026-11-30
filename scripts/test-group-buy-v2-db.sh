#!/usr/bin/env bash
set -euo pipefail
# Canonical history plus new migrations, in a disposable local stack only.
command -v psql >/dev/null || { echo "psql required" >&2; exit 1; }
exec node scripts/replay-canonical-migrations.mjs --group-buy-v2
