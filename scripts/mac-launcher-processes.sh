# Shared by start.command and stop.command. ROOT_DIR is the physical checkout.

zora_port_pids() {
  local output status=0
  output="$(lsof -nP -t -iTCP:"$1" -sTCP:LISTEN 2>&1)" || status=$?
  if [[ -z "$output" && "$status" -le 1 ]]; then return 0; fi
  if [[ "$status" -ne 0 ]] || ! [[ "$output" =~ ^[0-9]+($'\n'[0-9]+)*$ ]]; then
    printf '错误：无法检查端口 %s（lsof: %s）。\n' "$1" "$output" >&2
    return 1
  fi
  printf '%s\n' "$output" | awk '!seen[$0]++'
}

zora_process_command() {
  LC_ALL=C ps -ww -p "$1" -o command= 2>/dev/null
}

zora_process_cwd() {
  local cwd
  cwd="$(lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
  [[ "$cwd" == /* ]] && (cd -P "$cwd" 2>/dev/null && pwd -P)
}

zora_process_identity() {
  local before after cwd
  before="$(LC_ALL=C ps -ww -p "$1" -o lstart= -o command= 2>/dev/null)" || return 1
  cwd="$(zora_process_cwd "$1")" || return 1
  after="$(LC_ALL=C ps -ww -p "$1" -o lstart= -o command= 2>/dev/null)" || return 1
  [[ -n "$before" && "$before" == "$after" ]] || return 1
  printf '%s\n%s\n' "$cwd" "$after"
}

zora_supervisor() {
  local cwd command script
  cwd="$(zora_process_cwd "$1")" || return 1
  command="$(zora_process_command "$1")" || return 1
  case "$cwd" in
    "$ROOT_DIR") script="scripts/dev-server.mjs" ;;
    "$ROOT_DIR/apps/server") script="../../scripts/dev-server.mjs" ;;
    *) return 1 ;;
  esac
  [[ "$command" == "node $script" || "$command" == /*"/node $script" ]]
}

zora_within_launcher() {
  local pid="$1"
  local launcher_parent="${ZORA_LAUNCHER_PARENT:-${LOOMIC_LAUNCHER_PARENT:-}}"
  [[ -n "$launcher_parent" ]] || return 0
  while [[ "$pid" =~ ^[1-9][0-9]*$ && "$pid" -gt 1 ]]; do
    [[ "$pid" == "$launcher_parent" ]] && return 0
    pid="$(LC_ALL=C ps -p "$pid" -o ppid= 2>/dev/null | tr -d ' ')"
  done
  return 1
}

zora_listener_owned() {
  local pid="$1" cwd command parent parent_command
  zora_within_launcher "$pid" || return 1
  local node_pattern='^([^[:space:]]*/)?node[[:space:]]'
  cwd="$(zora_process_cwd "$pid")" || return 1
  command="$(zora_process_command "$pid")" || return 1
  case "$cwd" in
    "$ROOT_DIR/apps/server")
      [[ "$command" =~ $node_pattern && "$command" == *" --import tsx "* &&
        ( "$command" == *" src/server.ts" || "$command" == *" ./src/server.ts" ) ]]
      ;;
    "$ROOT_DIR/apps/web")
      parent="$(LC_ALL=C ps -p "$pid" -o ppid= 2>/dev/null | tr -d ' ')"
      if [[ "$command" == 'next-server ('* && "$parent" =~ ^[1-9][0-9]*$ ]] &&
         [[ "$(zora_process_cwd "$parent")" == "$cwd" ]]; then
        parent_command="$(zora_process_command "$parent")" || return 1
        command="$parent_command"
      fi
      [[ "$command" == 'next dev' || "$command" == 'next dev '* ||
        ( "$command" =~ $node_pattern &&
          ( "$command" == *'/next/dist/bin/next dev' || "$command" == *'/next/dist/bin/next dev '* ) ) ]]
      ;;
    *) return 1 ;;
  esac
}

zora_conflict() {
  printf '端口 %s 冲突：PID %s %s\n' "$1" "$2" "$(zora_process_command "$2")" >&2
}

zora_check_listeners() {
  local port listeners pid idx matched
  for port in "$@"; do
    listeners="$(zora_port_pids "$port")" || return 1
    for pid in $listeners; do
      matched=0
      for idx in "${!listener_pids[@]}"; do
        if [[ "$pid" == "${listener_pids[$idx]}" && "$port" == "${listener_ports[$idx]}" &&
          "$(zora_process_identity "$pid")" == "${listener_identities[$idx]}" ]]; then
          matched=1
          break
        fi
      done
      if [[ "$matched" -eq 0 ]]; then
        zora_conflict "$port" "$pid"
        return 1
      fi
      remaining=1
    done
  done
}

zora_signal() {
  local signal="$1" pid="$2" identity="$3" port="$4"
  if [[ "$(zora_process_identity "$pid")" != "$identity" ]]; then
    if kill -0 "$pid" 2>/dev/null; then
      zora_conflict "$port" "$pid"
      return 1
    fi
    return 0
  fi
  if ! kill -"$signal" "$pid" 2>/dev/null && kill -0 "$pid" 2>/dev/null; then
    printf '无法向 PID %s 发送 %s。\n' "$pid" "$signal" >&2
    return 1
  fi
}

zora_stop_ports() {
  local port listeners pid identity idx remaining attempt supervisor_pid supervisor_identity signal empty_checks
  local -a listener_pids=() listener_ports=() listener_identities=()
  for port in "$@"; do
    listeners="$(zora_port_pids "$port")" || return 1
    for pid in $listeners; do
      if ! identity="$(zora_process_identity "$pid")" || ! zora_listener_owned "$pid" ||
         [[ "$(zora_process_identity "$pid")" != "$identity" ]]; then
        zora_conflict "$port" "$pid"
        return 1
      fi
      listener_pids+=("$pid")
      listener_ports+=("$port")
      listener_identities+=("$identity")
    done
  done

  supervisor_pid="$(cat "$ROOT_DIR/data/.dev-server.pid" 2>/dev/null || true)"
  if [[ "$supervisor_pid" =~ ^[1-9][0-9]*$ ]] &&
     supervisor_identity="$(zora_process_identity "$supervisor_pid")" &&
     zora_within_launcher "$supervisor_pid" && zora_supervisor "$supervisor_pid"; then
    remaining=0
    zora_check_listeners "$@" || return 1
    zora_signal TERM "$supervisor_pid" "$supervisor_identity" 'API/Worker' || return 1
  fi

  for signal in TERM KILL; do
    for idx in "${!listener_pids[@]}"; do
      remaining=0
      zora_check_listeners "$@" || return 1
      zora_signal "$signal" "${listener_pids[$idx]}" "${listener_identities[$idx]}" "${listener_ports[$idx]}" || return 1
    done
    empty_checks=0
    for ((attempt = 0; attempt < PORT_CLEANUP_POLLS; attempt++)); do
      remaining=0
      zora_check_listeners "$@" || return 1
      if [[ "$remaining" -eq 0 ]]; then
        empty_checks=$((empty_checks + 1))
        [[ "$empty_checks" -lt 2 ]] || return 0
      else
        empty_checks=0
      fi
      sleep "$PORT_CLEANUP_INTERVAL"
    done
  done
  printf '端口仍被原进程占用。\n' >&2
  return 1
}
