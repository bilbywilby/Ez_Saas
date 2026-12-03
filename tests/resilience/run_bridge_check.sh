#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${EZ_ROOT:-$HOME/ez_saas}"
script_path="$REPO_DIR/scripts/ez-ops.sh"
nodes_file="$1"
out_dir="$2"

python3 - "$script_path" "$out_dir/omega_helpers.sh" << 'PYEOF'
import sys
from pathlib import Path

src = Path(sys.argv[1]).read_text(encoding="utf-8")
marker = "# --------------------------------------------------------- omega dag bridge"
idx = src.index(marker)
Path(sys.argv[2]).write_text(src[idx:] + "\n", encoding="utf-8")
PYEOF

source "$out_dir/omega_helpers.sh"
export REPO_DIR

omega_query_nodes "$nodes_file" "sync.**<connector>@failed" "." "tsv" > "$out_dir/matched.tsv"
grep -q "^sync\.crm\.push"$'\t'"failed"$'\t'"connector$" "$out_dir/matched.tsv"
grep -q "^sync\.crm\.exhausted"$'\t'"failed"$'\t'"connector$" "$out_dir/matched.tsv"

omega_retryable_nodes "$nodes_file" "sync.**<connector>@failed" "3" "quarantined" "tsv" > "$out_dir/retryable.tsv"
grep -q "^sync\.crm\.push"$'\t'"failed"$'\t'"1/3$" "$out_dir/retryable.tsv"
! grep -q 'sync\.crm\.exhausted' "$out_dir/retryable.tsv"
! grep -q 'sync\.quarantine\.hold' "$out_dir/retryable.tsv"

echo "PASS: omega-query.mjs and ez-ops.sh helpers verified"
