#!/bin/bash

# Zora Flow 停止脚本 - 优雅地停止所有服务但保留数据

set -u

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
cd "$ROOT_DIR" || exit 1

print_line() {
  printf '%s\n' "$1"
}

pause_before_exit() {
  printf '\n按回车键关闭此窗口...'
  read -r _ || true
}

print_line ""
print_line "Zora Flow 服务停止脚本"
print_line "==================="
print_line ""

# ── Stop Zora Flow services ──────────────────────────────────────
print_line "【1/1】停止 Zora Flow 服务（Web/API/Worker）..."

readonly PORT_CLEANUP_POLLS=25
readonly PORT_CLEANUP_INTERVAL=0.2
source "$ROOT_DIR/scripts/mac-launcher-processes.sh"

if ! zora_stop_ports 3000 3001; then
  print_line "请检查上述端口冲突或停止错误。"
  pause_before_exit
  exit 1
fi

print_line ""
print_line "Web/API 端口已释放，项目数据已保留。"
print_line "再次运行 start.command 即可恢复。"

pause_before_exit
