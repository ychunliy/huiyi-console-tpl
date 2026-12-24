#!/usr/bin/env bash
# An isolated, one-time order check. Do not source this file.
(
  set +x
  set -e
  cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
  if [[ $# -ne 1 || ( $1 != --last-90-days && ! $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ) ]]; then
    printf '%s\n' '请指定 --last-90-days，或提供要试拉的北京时间日期，例如 2026-12-23。' >&2
    exit 1
  fi
  if [[ ! -t 0 ]]; then
    printf '%s\n' '请在宝塔交互终端运行，不要把凭证写进命令或文件。' >&2
    exit 1
  fi
  if ! command -v node >/dev/null || [[ ! -f scripts/check-jushuitan-orders.cjs || ! -f services/jushuitan-client.service.cjs ]]; then
    printf '%s\n' '当前终端找不到 Node，或检查包未完整解压。' >&2
    exit 1
  fi
  unset JUSHUITAN_APP_KEY JUSHUITAN_APP_SECRET JUSHUITAN_ACCESS_TOKEN
  read -r -s -p 'App Key（粘贴后按回车，不会显示）: ' JUSHUITAN_APP_KEY
  printf '\n'
  read -r -s -p 'App Secret（粘贴后按回车，不会显示）: ' JUSHUITAN_APP_SECRET
  printf '\n'
  read -r -s -p 'Access Token（粘贴后按回车，不会显示）: ' JUSHUITAN_ACCESS_TOKEN
  printf '\n'
  export JUSHUITAN_APP_KEY JUSHUITAN_APP_SECRET JUSHUITAN_ACCESS_TOKEN
  exec node scripts/check-jushuitan-orders.cjs "$1"
)
