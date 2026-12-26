#!/bin/bash
# 取上游 comfy-colab-kit 的固定版本，盖上本项目的改动。用法：bash apply.sh <新目录>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
to=${1:?请写一个还不存在的目录}
[ ! -e "$to" ] || { echo "$to 已经存在，换一个新目录" >&2; exit 1; }
git clone -c core.autocrlf=false https://github.com/FireTable/comfy-colab-kit.git "$to"
git -C "$to" checkout -q 5b9e2059d12dde9756b8c9b2ab025e74a564cc12
cp -R "$here/overlay/." "$to/"
cp "$here/colab-rest" "$to/colab-rest" && chmod +x "$to/colab-rest"
echo "好了：$to"
