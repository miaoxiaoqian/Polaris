#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}/.."
N='/Applications/TaroBird.app/Contents/Resources/host/node'
if [[ ! -x "$N" ]]; then N="$(command -v node)"; fi
if [[ ! -f dist/src/hub/task-panel/plugin.js || ! -f client/dist/index.html ]]; then
  printf '%s\n' '请使用已编译的 TaroBird 任务版，或按照 README.md 构建后启动。'
  exit 1
fi
if [[ ! -d node_modules ]]; then
  host='/Applications/TaroBird.app/Contents/Resources/host'
  if [[ ! -d "$host/node_modules" || "$("$N" -p 'require(process.argv[1]).version' "$host/package.json")" != 1.11.6 ]]; then
    printf '%s\n' '需要本机已安装 TaroBird 1.11.6，或按说明在此目录安装 npm 依赖。'
    exit 1
  fi
  # Never link to the installed app: npm operations here must not modify its dependencies.
  temp="$(mktemp -d ./.tb-runtime.XXXXXXXX)"
  /usr/bin/ditto "$host/node_modules" "$temp/node_modules"
  [[ ! -e node_modules ]] || exit 1
  /bin/mv "$temp/node_modules" ./node_modules
  /bin/rmdir "$temp"
fi
exec "$N" task-plugin/start.mjs "$@"
