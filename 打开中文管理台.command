#!/bin/bash
# 仅在此进程内读取密钥，不要在这里写入密钥或启用命令追踪。
set +x
set -eu
cd -- "$(dirname -- "$0")"
# Finder 打开的终端不一定包含 Homebrew 的路径；已配置的 Node 仍优先。
export PATH="${PATH:-/usr/bin:/bin}:/opt/homebrew/bin:/usr/local/bin"
unset AGENTPHONE_API_KEY local_key

if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)'; then
  printf '%s\n' '需要 Node.js 22 或更高版本。安装后重新打开此文件：https://nodejs.org/zh-cn/download' '若使用 nvm 等工具，请在能运行 node -v 的终端进入项目，执行 bash ./打开中文管理台.command。' >&2
  exit 1
fi

printf '%s\n' '晓思 · AgentPhone 中文号码管理台' '' '  按回车：看虚构号码演示，不连接 AgentPhone。' '  粘贴 API 密钥并按回车：查看自己项目的号码与记录（输入不显示字符）。' '  密钥只供本次使用；此工具不会充值、发短信或拨号。' ''
printf 'API 密钥（演示请留空）：'
if ! IFS= read -r -s local_key; then
  printf '\n未收到输入，已退出。请重新打开启动文件。\n' >&2
  exit 1
fi
printf '\n请保留此终端；结束或切换模式时，在这里按 Ctrl+C。\n'
# Bash 的进程替换将内建 printf 的输出送入匿名管道；密钥不进入
# Node 参数、Node 进程环境、浏览器或配置文件；exec 确保 Ctrl+C 直接到达服务。
OPEN_BROWSER="${OPEN_BROWSER:-1}" exec node server.mjs --key-stdin < <(printf '%s' "$local_key")
