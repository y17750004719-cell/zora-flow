#!/bin/bash

# Zora macOS development launcher.
# This file is intentionally conservative: it validates the local setup but
# never installs dependencies, creates .env.local, or prints secret values.

set -u

# Finder does not always inherit the interactive shell PATH. Include the
# standard user and Homebrew locations used by Node.js and Corepack first.
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
cd "$ROOT_DIR" || exit 1
export ZORA_NO_WATCH="${ZORA_NO_WATCH:-${LOOMIC_NO_WATCH:-1}}"

# Finder-launched .command files may not inherit the user's interactive shell
# PATH. Resolve pnpm directly, with Corepack as the fallback for projects that
# declare a packageManager version in package.json.
PNPM_CMD=()
# Prefer Corepack so the packageManager version declared by this project is
# used even when another pnpm version appears earlier in Finder's PATH.
if command -v corepack >/dev/null 2>&1; then
  PNPM_CMD=("$(command -v corepack)" pnpm)
elif [[ -x "/usr/local/bin/corepack" ]]; then
  PNPM_CMD=("/usr/local/bin/corepack" pnpm)
elif [[ -x "/opt/homebrew/bin/corepack" ]]; then
  PNPM_CMD=("/opt/homebrew/bin/corepack" pnpm)
elif command -v pnpm >/dev/null 2>&1; then
  PNPM_CMD=("$(command -v pnpm)")
elif [[ -x "/opt/homebrew/bin/pnpm" ]]; then
  PNPM_CMD=("/opt/homebrew/bin/pnpm")
elif [[ -x "/usr/local/bin/pnpm" ]]; then
  PNPM_CMD=("/usr/local/bin/pnpm")
fi

readonly WEB_PORT=3000
readonly API_PORT=3001
readonly ENV_FILE="$ROOT_DIR/.env.local"
readonly PORT_CLEANUP_POLLS=25
readonly PORT_CLEANUP_INTERVAL=0.2

print_line() {
  printf '%s\n' "$1"
}

pause_before_exit() {
  printf '\n按回车键关闭此窗口...'
  read -r _ || true
}

env_value() {
  local key="$1"
  local line value

  line="$(awk -v key="$key" '
    $0 ~ "^[[:space:]]*" key "[[:space:]]*=" { value = $0 }
    END { print value }
  ' "${2:-$ENV_FILE}" 2>/dev/null)"

  [[ -n "$line" ]] || return 1
  value="${line#*=}"
  value="${value%%#*}"
  value="$(printf '%s' "$value" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  if [[ "$value" == \"*\" && "$value" == *\" ]]; then
    value="${value:1:${#value}-2}"
  elif [[ "$value" == \'*\' && "$value" == *\' ]]; then
    value="${value:1:${#value}-2}"
  fi
  [[ -n "$value" ]] || return 1
  printf '%s' "$value"
}

print_line ""
print_line "Zora 开发环境启动器"
print_line "===================="
print_line "项目目录：$ROOT_DIR"
print_line ""

print_line "【1/2】检查依赖和环境变量..."

if [[ "${#PNPM_CMD[@]}" -eq 0 ]]; then
  print_line "错误：未找到 pnpm 或 Corepack。请先安装 Node.js 22+，再重新运行此文件。"
  pause_before_exit
  exit 1
fi

# Workspace lifecycle scripts call `pnpm` themselves. Put a temporary shim
# first so those nested calls use the same Corepack-selected version too.
PNPM_SHIM_DIR="${TMPDIR:-/tmp}/zora-pnpm-bin-$$"
mkdir -p "$PNPM_SHIM_DIR"
if [[ "${#PNPM_CMD[@]}" -gt 1 ]]; then
  "${PNPM_CMD[0]}" enable --install-directory "$PNPM_SHIM_DIR"
else
  ln -s "${PNPM_CMD[0]}" "$PNPM_SHIM_DIR/pnpm"
fi
export PATH="$PNPM_SHIM_DIR:$PATH"

if [[ ! -f "$ROOT_DIR/package.json" ]]; then
  print_line "错误：未找到项目根目录 package.json。"
  pause_before_exit
  exit 1
fi

if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
  print_line "错误：未找到 node_modules。请在项目根目录执行："
  print_line "  pnpm install"
  pause_before_exit
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  print_line "错误：未找到 .env.local。请先执行："
  print_line "  cp .env.example .env.local"
  print_line "然后填写 AI Provider 配置，也可启动后在设置中配置。"
  pause_before_exit
  exit 1
fi


# The preflight imports Shared, and an existing dist may have stale exports.
if ! "${PNPM_CMD[@]}" --filter @zora/shared build; then
  print_line "错误：无法构建启动检查所需的共享模块。"
  pause_before_exit
  exit 1
fi

if ! (cd "$ROOT_DIR/apps/server" && node --env-file="$ENV_FILE" --import tsx scripts/check-agent-provider.ts); then
  print_line "请检查当前数据目录中的聊天连接、模型及凭据配置，或参考 .env.example。"
  pause_before_exit
  exit 1
fi

OPEN_PENCIL_RELEASE="$ROOT_DIR/integrations/open-pencil/release.json"
OPEN_PENCIL_INSTALLER="$ROOT_DIR/integrations/open-pencil/scripts/install-bundle.mjs"
if [[ ! -f "$ROOT_DIR/integrations/open-pencil/dist/index.html" &&
  -z "${ZORA_OPEN_PENCIL_DIR:-}" && "${ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL:-}" != "1" &&
  -f "$OPEN_PENCIL_RELEASE" && -f "$OPEN_PENCIL_INSTALLER" ]] &&
  grep -Eq '"archiveSha256"[[:space:]]*:[[:space:]]*"[0-9a-f]{64}"' "$OPEN_PENCIL_RELEASE" &&
  node "$OPEN_PENCIL_INSTALLER" --check-auto; then
  print_line "检测到本地缺少 OpenPencil 资源包，正在自动拉取 Release 包..."
  if ! node "$OPEN_PENCIL_INSTALLER" --auto; then
    print_line "提示：OpenPencil 自动拉取未完成（原因见上方输出），将继续启动 Zora 主服务。"
    print_line "稍后可在网络恢复后手动重试：pnpm open-pencil:install"
  fi
fi
PHOTOCRAFT_RELEASE="$ROOT_DIR/integrations/photocraft/release.json"
PHOTOCRAFT_INSTALLER="$ROOT_DIR/integrations/photocraft/scripts/install-bundle.mjs"
if [[ ! -f "$ROOT_DIR/integrations/photocraft/dist/index.html" &&
  -z "${ZORA_PHOTOCRAFT_DIR:-}" && "${ZORA_SKIP_PHOTOCRAFT_AUTO_INSTALL:-}" != "1" &&
  -f "$PHOTOCRAFT_RELEASE" && -f "$PHOTOCRAFT_INSTALLER" ]] &&
  grep -Eq '"archiveSha256"[[:space:]]*:[[:space:]]*"[0-9a-f]{64}"' "$PHOTOCRAFT_RELEASE" &&
  node "$PHOTOCRAFT_INSTALLER" --check-auto; then
  print_line "检测到本地缺少 PhotoCraft 资源包，正在自动拉取 Release 包..."
  (if ! node "$PHOTOCRAFT_INSTALLER" --auto; then
    print_line "提示：PhotoCraft 自动拉取未完成（原因见上方输出），将继续启动 Zora 主服务。"
    print_line "稍后可在网络恢复后手动重试：pnpm photocraft:install"
  fi) &
fi

NEXT_PUBLIC_SERVER_BASE_URL_VALUE="$(env_value NEXT_PUBLIC_SERVER_BASE_URL 2>/dev/null || true)"
if [[ -n "$NEXT_PUBLIC_SERVER_BASE_URL_VALUE" ]]; then
  export NEXT_PUBLIC_SERVER_BASE_URL="$NEXT_PUBLIC_SERVER_BASE_URL_VALUE"
fi

source "$ROOT_DIR/scripts/mac-launcher-processes.sh"

print_line ""
print_line "【2/2】准备本地数据并启动服务..."
print_line ""

if ! zora_stop_ports "$WEB_PORT" "$API_PORT"; then
  print_line "未启动 Zora，请先处理上述端口冲突。"
  pause_before_exit
  exit 1
fi

DEV_PID=""
DEV_STARTED=""
is_launcher_child() {
  [[ -n "$DEV_STARTED" && "$(LC_ALL=C ps -p "$DEV_PID" -o lstart= 2>/dev/null)" == "$DEV_STARTED" &&
    "$(ps -p "$DEV_PID" -o ppid= 2>/dev/null | tr -d ' ')" == "$$" &&
    "$(zora_process_cwd "$DEV_PID")" == "$ROOT_DIR" ]]
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$DEV_PID" ]] && kill -0 "$DEV_PID" 2>/dev/null; then
    print_line ""
    print_line "正在停止 Zora 服务..."
    if is_launcher_child; then
      ZORA_LAUNCHER_PARENT="$DEV_PID" LOOMIC_LAUNCHER_PARENT="$DEV_PID" zora_stop_ports "$WEB_PORT" "$API_PORT" || true
      if is_launcher_child; then kill -TERM "$DEV_PID" 2>/dev/null || true; fi
    fi
    wait "$DEV_PID" 2>/dev/null || true
  fi
  exit "$status"
}

trap 'exit 130' INT TERM
trap cleanup EXIT

mkdir -p "$ROOT_DIR/data/storage/project-assets"
print_line "数据默认保存在：$ROOT_DIR/data"
print_line "检查通过，正在启动 Web、API 和 Worker..."
print_line "日志将在此窗口持续显示。按 Ctrl+C 可停止全部服务。"
print_line ""

"${PNPM_CMD[@]}" dev &
DEV_PID=$!
DEV_STARTED="$(LC_ALL=C ps -p "$DEV_PID" -o lstart= 2>/dev/null)"

web_ready=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 -o /dev/null "http://127.0.0.1:$WEB_PORT" 2>/dev/null; then
    web_ready=1
    break
  fi
  sleep 1
done

if [[ "$web_ready" -eq 1 ]]; then
  print_line ""
  print_line "Web 已就绪，正在打开 http://localhost:$WEB_PORT"
  open "http://localhost:$WEB_PORT"
else
  print_line ""
  print_line "提示：等待 Web 超时，服务仍在运行，请查看上方日志。"
fi

wait "$DEV_PID"
