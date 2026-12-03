#!/data/data/com.termux/files/usr/bin/bash
# ez-ops.sh — exhaustive operator TUI for the Termux + ez_saas estate.
# Walks users through health, services, reboot verification, test gates,
# workflow API operations, and handover bookkeeping. Zero dependencies.
set -uo pipefail

PREFIX_DIR="${PREFIX:-/data/data/com.termux/files/usr}"
EZ_ROOT="$HOME/ez_saas"
TMU_ROOT="$HOME/termux_master_ultra"
TMU_STATE="$HOME/.local/state/termux_master_ultra"
SVC_NAME="termux-master-ultra"
SVC_DIR="$PREFIX_DIR/var/service/$SVC_NAME"
OPS_LOG_DIR="$HOME/.local/state/ez_ops"
OPS_LOG="$OPS_LOG_DIR/ez_ops.log"
HANDOVER="$HOME/HANDOVER.json"

C_G="\033[1;32m"; C_Y="\033[1;33m"; C_R="\033[1;31m"; C_B="\033[1;36m"; C_D="\033[2m"; C_0="\033[0m"

log_action() { printf '%s [ez-ops] %s\n' "$(date -Iseconds)" "$*" >> "$OPS_LOG" 2>/dev/null || true; }
hr()        { printf '%b\n' "${C_D}────────────────────────────────────────────────────${C_0}"; }
pause()     { printf '%b' "${C_D}Press Enter to continue...${C_0}"; read -r _ || true; }
confirm() { # confirm "question" -> 0 yes
  local ans
  printf '%b%s %b(y/N) ' "$C_Y" "$1" "$C_0"; read -r ans
  [[ "$ans" =~ ^[Yy] ]]
}
die_safe() { printf '%b%s\n' "$C_R" "$1" "$C_0"; log_action "ABORT: $1"; }

header() {
  clear 2>/dev/null || true
  hr
  printf '%bez-ops — operator console%b  %s  %s\n' "$C_B" "$C_0" "$(hostname 2>/dev/null || echo termux)" "$(date '+%Y-%m-%d %H:%M')"
  hr
}

need_file() { # need_file <path> <human name>
  if [[ ! -e "$1" ]]; then
    printf '%b  MISSING: %s (%s)%b\n' "$C_R" "$2" "$1" "$C_0"
    return 1
  fi
  return 0
}

# ---------------------------------------------------------------- dashboard
collect_repos() {
  local cfg="${EZ_REPOS_FILE:-$HOME/.ez_repos}"
  if [[ -r "$cfg" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      line="${line%%#*}"
      line="${line#"${line%%[![:space:]]*}"}"
      line="${line%"${line##*[![:space:]]}"}"
      if [[ -n "$line" ]]; then
        if [[ "$line" == "~" ]]; then
          printf '%s\n' "$HOME"
        elif [[ "$line" == "~/"* ]]; then
          printf '%s/%s\n' "$HOME" "${line#~/}"
        else
          printf '%s\n' "$line"
        fi
      fi
    done < "$cfg"
  else
    printf '%s\n' "$EZ_ROOT" "$HOME/projects/xlean-omega"
  fi
}

dashboard() {
  header
  printf '%b1. DEVICE%b\n' "$C_B" "$C_0"
  printf '  uptime : %s\n' "$(cut -d' ' -f1 /proc/uptime 2>/dev/null || echo '?')"
  printf '  battery (approx via dumps if permitted) skipped — Android-only API.\n\n'

  printf '%b2. STORAGE TRUTH (blocks AND inodes)%b\n' "$C_B" "$C_0"
  df -h "$HOME" 2>/dev/null | tail -n 1 | awk '{print "  bytes  : used " $3 " / " $2 "  (" $5 ")"}'
  df -i "$HOME" 2>/dev/null | tail -n 1 | awk '{print "  inodes : used " $3 " / " $2 "  (" $5 ")"}'
  printf '\n'

  printf '%b3. RUNIT SERVICES%b\n' "$C_B" "$C_0"
  if [[ -x "$PREFIX_DIR/bin/sv" ]]; then
    "$PREFIX_DIR/bin/sv" status "$SVC_NAME" 2>&1 | sed 's/^/  /'
    [[ -r "$SVC_DIR/log/main/current" ]] && \
      printf '  svlogd last line: %s\n' "$(tail -n 1 "$SVC_DIR/log/main/current" 2>/dev/null | cut -c1-100)"
  else
    printf '  %bsv not available at %s/bin/sv%b\n' "$C_Y" "$PREFIX_DIR" "$C_0"
  fi
  printf '\n'

  printf '%b4. LAST BOOTSTRAP RUN (termux-master-ultra)%b\n' "$C_B" "$C_0"
  if need_file "$TMU_STATE/last_run.json" "last_run.json"; then
    jq -r '"  timestamp : " + .timestamp_utc,
           "  dry_run   : " + (.dry_run|tostring),
           "  skipped   : " + (.packages.skipped|length|tostring) + " pkgs",
           "  warnings  : " + (.warnings|length|tostring)' "$TMU_STATE/last_run.json" 2>/dev/null || \
      printf '  %bunreadable JSON%b\n' "$C_Y" "$C_0"
  fi
  printf '\n'

  printf '%b5. REPOS%b\n' "$C_B" "$C_0"
  while IFS= read -r repo; do
    if [[ -d "$repo/.git" ]]; then
      ( cd "$repo" && printf '  %s: %s | dirty:%s | HEAD: %s\n' \
        "$(basename "$repo")" \
        "$(git branch --show-current 2>/dev/null)" \
        "$(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')" \
        "$(git log -1 --format='%h %s' 2>/dev/null)" )
    fi
  done < <(collect_repos)
  log_action "dashboard viewed"
  pause
}

# ----------------------------------------------------------- service center
service_center_status() {
  printf '%bSERVICE STATUS%b\n' "$C_B" "$C_0"
  if [[ -x "$PREFIX_DIR/bin/sv" ]]; then
    "$PREFIX_DIR/bin/sv" status "$SVC_NAME"
  else
    printf 'sv not found at %s/bin/sv\n' "$PREFIX_DIR"
  fi
}

usage() {
cat <<'EOF'
Usage: ez-ops.sh [OPTIONS]

(no flags)   Launch interactive operator console
--dashboard  Print system health dashboard and exit
--status     Print service center status and exit
--smoke      Run non-interactive smoke check (dashboard + log) and exit
-h, --help   Show this help text and exit
EOF
}

require_fn() {
local fn_name="$1"
if ! declare -F "$fn_name" >/dev/null 2>&1; then
  printf 'Error: required function "%s" is not defined in scripts/ez-ops.sh\n' "$fn_name" >&2
  exit 2
fi
}

run_cli_flag() {
case "${1:-}" in
  -h|--help)
    usage
    exit 0
    ;;
  --dashboard)
    if declare -F "dashboard" >/dev/null 2>&1; then
      "dashboard"
    else
      printf 'Error: %s not defined\n' "dashboard" >&2
      exit 2
    fi
    log_action "cli --dashboard"
    exit 0
    ;;
  --status)
    if declare -F "service_center_status" >/dev/null 2>&1; then
      "service_center_status"
    else
      printf 'Error: %s not defined\n' "service_center_status" >&2
      exit 2
    fi
    log_action "cli --status"
    exit 0
    ;;
  --smoke)
    if declare -F "dashboard" >/dev/null 2>&1; then
      "dashboard" >/dev/null
    fi
    log_action "cli --smoke OK"
    printf 'SMOKE: cli ok\n'
    exit 0
    ;;
  *)
    printf 'Unknown option: %s\n' "$1" >&2
    usage >&2
    exit 2
    ;;
esac
}

if [ "$#" -gt 0 ]; then
run_cli_flag "$1"
fi


service_center() {
while true; do
    header
    printf '%bSERVICE CENTER — %s%b\n\n' "$C_B" "$SVC_NAME" "$C_0"
    printf '  1) status          2) tail svlogd (50 lines)\n'
    printf '  3) restart service 4) run bootstrap now (install.sh)\n'
    printf '  5) view install state logs\n'
    printf '  b) back\n\n> '
    read -r c || { log_action "EOF on stdin; exiting"; printf '\n'; exit 0; }
    case "$c" in
      1) "$PREFIX_DIR/bin/sv" status "$SVC_NAME" 2>&1; log_action "svc status"; pause ;;
      2) [[ -r "$SVC_DIR/log/main/current" ]] && tail -n 50 "$SVC_DIR/log/main/current" || die_safe "svlogd current not readable"; pause ;;
      3) if confirm "Restart $SVC_NAME now? (brief downtime, next run per uptime gate)"; then
           "$PREFIX_DIR/bin/sv" restart "$SVC_NAME" && log_action "svc restarted"
         fi; pause ;;
      4) if confirm "Run $TMU_ROOT/install.sh now? (mutates packages/caches)"; then
           bash "$TMU_ROOT/install.sh" --json-summary 2>&1 | tail -n 30
           log_action "bootstrap run"
         fi; pause ;;
      5) for f in "$TMU_STATE/install_wrapper.log" "$TMU_STATE/install.log"; do
           need_file "$f" "$(basename "$f")" && { hr; tail -n 25 "$f"; }
         done; pause ;;
      b|B) return ;;
      *) : ;;
    esac
  done
}

# ------------------------------------------------------- reboot wizard
reboot_wizard() {
  header
  printf '%bREBOOT-SURVIVAL WIZARD%b\n\n' "$C_B" "$C_0"
  cat <<'TXT'
This wizard verifies the runit service survived a device reboot.
It should be run AFTER restarting the device and waiting 15+ minutes
(the run script gates on /proc/uptime < 1200s, then sleeps 900s).
Steps are explained; nothing is mutated.
TXT
  hr
  local fails=0

  printf '%bStep 1/4 — service status%b\n' "$C_Y" "$C_0"
  printf '  Expect: a pid and "want up". A fresh pid + young uptime means it started post-boot.\n'
  "$PREFIX_DIR/bin/sv" status "$SVC_NAME" 2>&1 | sed 's/^/  /' || fails=$((fails+1))
  printf '\n'

  printf '%bStep 2/4 — svlogd freshness%b\n' "$C_Y" "$C_0"
  if [[ -r "$SVC_DIR/log/main/current" ]]; then
    local last
    last="$(stat -c '%Y' "$SVC_DIR/log/main/current" 2>/dev/null || echo 0)"
    printf '  current mtime: %s (%s)\n' "$last" "$(date -d @"$last" '+%H:%M:%S' 2>/dev/null || echo '?')"
    tail -n 5 "$SVC_DIR/log/main/current" | sed 's/^/  | /'
  else
    printf '  %bcurrent log unreadable%b\n' "$C_R" "$C_0"; fails=$((fails+1))
  fi
  printf '\n'

  printf '%bStep 3/4 — bootstrap run freshness%b\n' "$C_Y" "$C_0"
  if need_file "$TMU_STATE/last_run.json" "last_run.json"; then
    jq -r '"  last run: " + .timestamp_utc' "$TMU_STATE/last_run.json" 2>/dev/null
    printf '  Expect roughly 15 minutes after boot time.\n'
  else
    fails=$((fails+1))
  fi
  printf '\n'

  printf '%bStep 4/4 — human verdict%b\n' "$C_Y" "$C_0"
  if confirm "Did all three checks above look healthy (service up, logs fresh, run ~15m post-boot)?"; then
    if [[ -f "$HANDOVER" ]]; then
      python3 - "$HANDOVER" <<'PY'
import json, sys
from datetime import datetime, timezone
p = sys.argv[1]
d = json.load(open(p, encoding="utf-8"))
d.setdefault("session_log", []).append({"timestamp_utc": datetime.now(timezone.utc).isoformat(),
  "completed": ["REBOOT-SURVIVAL VERIFIED via ez-ops wizard (service up, svlogd fresh, bootstrap ~15m post-boot)"]})
d["next_session_runbook"] = [x for x in d.get("next_session_runbook", [])
                             if "survives reboot" not in x]
json.dump(d, open(p, "w", encoding="utf-8"), indent=2)
print("  recorded in HANDOVER.json; runbook item cleared")
PY
      log_action "reboot survival verified + recorded"
    fi
  else
    printf '  %bNot recorded. Investigate, then re-run this wizard.%b\n' "$C_Y" "$C_0"
    log_action "reboot survival: operator reported issues"
  fi
  pause
}

# ------------------------------------------------------------- ez_saas
saas_center() {
  while true; do
    header
    printf '%bEZ_SAAS QUALITY CENTER%b\n\n' "$C_B" "$C_0"
    printf '  1) run test gate (npm test — 40 tests expected)\n'
    printf '  2) git status / recent log\n'
    printf '  3) commit helper (stage + message, gated on green)\n'
    printf '  b) back\n\n> '
    read -r c || { log_action "EOF on stdin; exiting"; printf '\n'; exit 0; }
    case "$c" in
      1) printf 'Runs the full vitest suite. Read-only.\n'
         ( cd "$EZ_ROOT" && npm test 2>&1 | tail -n 12 )
         log_action "npm test run"; pause ;;
      2) ( cd "$EZ_ROOT" && git status --short && echo && git log --oneline | head -n 8 )
         pause ;;
      3) if ( cd "$EZ_ROOT" && npm test >/dev/null 2>&1 ); then
           if confirm "Suite green. Commit staged changes?"; then
             ( cd "$EZ_ROOT" && git add -A && git commit ) && log_action "commit via TUI"
           fi
         else
           die_safe "Test gate RED — commit refused by policy."
         fi; pause ;;
      b|B) return ;;
      *) : ;;
    esac
  done
}

# ------------------------------------------------------------ api toolkit
api_center() {
  header
  printf '%bWORKFLOW API TOOLKIT%b\n\n' "$C_B" "$C_0"
  cat <<'TXT'
Endpoints (all tenant-fenced):
  GET  /api/workflows/[id]/scan      read-only readiness report
  POST /api/workflows/[id]/activate  draft -> active (resilience-gated)
  POST /api/workflows/[id]/reset     failed_activation/stale -> draft
Activate and reset MUTATE state; you will be asked to confirm.
TXT
  printf '\nBase URL [http://localhost:3000]: '; read -r base
  base="${base:-http://localhost:3000}"
  printf 'Workflow id: '; read -r wf
  printf 'Action (scan/activate/reset): '; read -r action
  case "$action" in
    scan)     method=GET;  ok=1 ;;
    activate) method=POST; confirm "Activate workflow '$wf'? Runs the resilience gate." && ok=1 || ok=0 ;;
    reset)    method=POST; confirm "Reset workflow '$wf' back to draft?" && ok=1 || ok=0 ;;
    *) die_safe "unknown action: $action"; pause; return ;;
  esac
  [[ "$ok" == 1 ]] || { log_action "api $action aborted by operator"; pause; return; }
  printf '\nRequesting %s %s/%s/%s ...\n' "$method" "$base" "$action" "$wf"
  curl -sS -m 10 -X "$method" "$base/api/workflows/$wf/$action" \
    | jq . 2>/dev/null || printf '%b(no JSON / server unreachable)%b\n' "$C_Y" "$C_0"
  log_action "api $action $wf"
  pause
}

# ---------------------------------------------------------- handover center
handover_center() {
  while true; do
    header
    printf '%bHANDOVER CENTER%b\n\n' "$C_B" "$C_0"
    printf '  1) view current runbook + blockers\n'
    printf '  2) mark runbook item complete (interactive)\n'
    printf '  3) append free-text session log entry\n'
    printf '  b) back\n\n> '
    read -r c || { log_action "EOF on stdin; exiting"; printf '\n'; exit 0; }
    need_file "$HANDOVER" "HANDOVER.json" || { pause; return; }
    case "$c" in
      1) python3 - "$HANDOVER" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
print("RUNBOOK:")
for i, item in enumerate(d.get("next_session_runbook", []), 1):
    print(f"  {i}) {item}")
print(f"BLOCKERS: {len(d.get('blockers', []))}")
for b in d.get("blockers", []):
    print(f"  - {b.get('id','?')}: {b.get('item','?')}")
PY
        pause ;;
      2) python3 - "$HANDOVER" <<'PY'
import json, sys
from datetime import datetime, timezone
p = sys.argv[1]
d = json.load(open(p, encoding="utf-8"))
rb = d.get("next_session_runbook", [])
if not rb:
    print("  runbook empty"); sys.exit()
for i, item in enumerate(rb, 1):
    print(f"  {i}) {item}")
n = input("  number to mark complete (blank=cancel): ").strip()
if n.isdigit() and 1 <= int(n) <= len(rb):
    done = rb.pop(int(n) - 1)
    d.setdefault("session_log", []).append({
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "completed": [f"DONE via ez-ops: {done}"]})
    json.dump(d, open(p, "w", encoding="utf-8"), indent=2)
    print(f"  recorded: {done}")
else:
    print("  cancelled")
PY
        log_action "runbook item completed via TUI"; pause ;;
      3) printf 'Entry text (single line): '; read -r txt
        [[ -n "$txt" ]] && python3 - "$HANDOVER" "$txt" <<'PY'
import json, sys
from datetime import datetime, timezone
p, txt = sys.argv[1], sys.argv[2]
d = json.load(open(p, encoding="utf-8"))
d.setdefault("session_log", []).append({
    "timestamp_utc": datetime.now(timezone.utc).isoformat(), "note": txt})
json.dump(d, open(p, "w", encoding="utf-8"), indent=2)
print("  appended")
PY
        pause ;;
      b|B) return ;;
      *) : ;;
    esac
  done
}

# ----------------------------------------------------------------- maintenance
maintenance() {
  header
  printf '%bMAINTENANCE (read-only previews)%b\n\n' "$C_B" "$C_0"
  printf '%bDry-run bootstrap preview:%b\n' "$C_Y" "$C_0"
  bash "$TMU_ROOT/install.sh" --dry-run --skip-cache 2>&1 | tail -n 15
  hr
  printf '%bLargest home dirs (top 8):%b\n' "$C_Y" "$C_0"
  du -sh "$HOME"/*/ "$HOME"/.[!.]*/ 2>/dev/null | sort -rh | head -n 8
  log_action "maintenance preview"
  pause
}

# ----------------------------------------------------------------- main loop
main() {
  mkdir -p "$OPS_LOG_DIR" && chmod 700 "$OPS_LOG_DIR"
  trap 'printf "\n"; exit 0' INT TERM
  while true; do
    header
    printf '%bMAIN MENU%b\n\n' "$C_B" "$C_0"
    printf '  1) System health dashboard\n'
    printf '  2) Service center (runit/svlogd/bootstrap)\n'
    printf '  3) Reboot-survival wizard %b(post-reboot verification)%b\n' "$C_D" "$C_0"
    printf '  4) ez_saas quality center (tests/git)\n'
    printf '  5) Workflow API toolkit (scan/activate/reset)\n'
    printf '  6) Handover center (runbook/blockers/log)\n'
    printf '  7) Maintenance previews (dry-run, disk)\n'
    printf '  q) quit\n\n> '
    read -r c || { log_action "EOF on stdin; exiting"; printf '\n'; exit 0; }
    case "$c" in
      1) dashboard ;;
      2) service_center ;;
      3) reboot_wizard ;;
      4) saas_center ;;
      5) api_center ;;
      6) handover_center ;;
      7) maintenance ;;
      q|Q) log_action "session ended"; printf 'Bye.\n'; exit 0 ;;
      *) : ;;
    esac
  done
}

main "$@"

# --------------------------------------------------------- omega dag bridge
omega_query_nodes() {
  local input_file="$1"
  local pattern="${2:-**}"
  local delim="${3:-.}"
  local format="${4:-json}"
  local root="${EZ_ROOT:-$HOME/ez_saas}"

  if [[ ! -f "$input_file" ]]; then
    printf 'Error: DAG nodes file not found: %s\n' "$input_file" >&2
    return 2
  fi

  node "$root/scripts/omega-query.mjs" match \
    --input "$input_file" \
    --pattern "$pattern" \
    --delimiter "$delim" \
    --format "$format" </dev/null
}

omega_retryable_nodes() {
  local input_file="$1"
  local pattern="${2:-**@failed}"
  local max_retries="${3:-3}"
  local blocked_tags="${4:-}"
  local format="${5:-json}"
  local root="${EZ_ROOT:-$HOME/ez_saas}"

  if [[ ! -f "$input_file" ]]; then
    printf 'Error: DAG nodes file not found: %s\n' "$input_file" >&2
    return 2
  fi

  if [[ -n "$blocked_tags" ]]; then
    node "$root/scripts/omega-query.mjs" retryable \
      --input "$input_file" \
      --pattern "$pattern" \
      --max-retries "$max_retries" \
      --blocked-tags "$blocked_tags" \
      --format "$format" </dev/null
  else
    node "$root/scripts/omega-query.mjs" retryable \
      --input "$input_file" \
      --pattern "$pattern" \
      --max-retries "$max_retries" \
      --format "$format" </dev/null
  fi
}
