#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}/.."
if ! command -v node >/dev/null; then
  printf '%s\n' '请先安装 Node.js 22.12 或更高版本，再启动 Polaris。'
  exit 1
fi
if [[ ! -d node_modules || ! -f dist/src/hub/task-panel/plugin.js || ! -f client/dist/index.html ]]; then
  printf '%s\n' '请先按 task-plugin/README.md 构建 Polaris，再打开任务版。'
  exit 1
fi
exec node task-plugin/start.mjs "$@"
