#!/usr/bin/env bash
# テストの機械に入れる物（apt の GDAL・NumPy、Playwright の Chromium とその動作に要るもの）をそろえる。.github/workflows/tests.yml から使う。
#
# 毎回入れると 1 分ほどかかり、Ubuntu の配布サーバーが遅い日は 10 分を超える。そこで、入れたあとに増えた・変わったファイルを
# 1 つにまとめて GitHub のキャッシュに控えておき、次からはそれを広げるだけにする。控えの鍵は、機械のイメージの版・Playwright の版・
# このファイルの中身。同じ版の機械は中身も同じなので、広げれば入れたときと同じになる（イメージの版は 1〜2 週ごとに変わり、そのとき作り直す）。
#
#   env.sh key            控えの鍵を出す
#   env.sh ready <控え>    控えがあれば広げる。ない・使えないときは、はじめから入れる
#   env.sh pack <控え>     はじめから入れたときに、控えを作る
set -euo pipefail
cd "$(dirname "$0")/../.."
MARK=/tmp/ci-env.mark # 入れる直前の時刻

key() {
  local playwright
  playwright=$(node -p "require('./package-lock.json').packages['node_modules/playwright'].version")
  echo "env-${ImageOS:-none}-${ImageVersion:-none}-pw$playwright-$(sha256sum .github/ci/env.sh | cut -c1-12)"
}

# apt の読み込み。時間内に終わらなければ、配布サーバーをもとの archive.ubuntu.com に替えてもう 1 回
apt_get() {
  local limit=$1
  shift
  sudo timeout "$limit" apt-get -q "$@" && return
  echo "::warning::apt-get $1 が $limit 秒で終わらない。配布サーバーを替えてやり直す"
  sudo sed -i -E 's#https?://[a-z0-9.-]*archive\.ubuntu\.com#http://archive.ubuntu.com#g' /etc/apt/apt-mirrors.txt /etc/apt/sources.list.d/*.sources 2> /dev/null || true
  sudo apt-get -q "$@"
}

install() {
  touch "$MARK"
  sleep 1
  sudo rm -f /var/lib/man-db/auto-update # man のデータベースの作り直しを止める
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
  apt_get 60 update
  apt_get 120 install -y --no-install-recommends --download-only python3-gdal python3-numpy
  sudo -E apt-get install -y -q --no-install-recommends python3-gdal python3-numpy
  npx playwright install --with-deps chromium
}

check() {
  /usr/bin/python3 -c "from osgeo import gdal; import numpy; print('GDAL', gdal.__version__, 'NumPy', numpy.__version__)" &&
    node -e "require('playwright').chromium.launch().then(async (b) => { console.log('Chromium', b.version()); await b.close(); })"
}

ready() {
  if [ -f "$1" ]; then
    if sudo tar -I 'zstd -T0' -xpf "$1" -C / && check; then return; fi
    echo "::warning::控えが使えないので、はじめから入れる"
  fi
  install
  check
}

pack() {
  # アカウントの一覧と、機械ごとに違うもの・作り直せるものは入れない
  sudo find /usr /etc /var/lib /var/cache/fontconfig "$HOME/.cache/ms-playwright" -xdev \
    \( -path /var/lib/apt -o -path /var/lib/docker -o -path /var/lib/containerd -o -path /var/lib/systemd -o -path /var/lib/waagent \
       -o -path '/etc/passwd*' -o -path '/etc/shadow*' -o -path '/etc/group*' -o -path '/etc/gshadow*' -o -path '/etc/sub[ug]id*' \
       -o -path /usr/share/doc -o -path /usr/share/man -o -path /etc/hosts -o -path /etc/hostname -o -path /etc/resolv.conf -o -path /etc/machine-id \) -prune \
    -o -cnewer "$MARK" ! -type s -print0 |
    sudo tar -C / --no-recursion -I 'zstd -T0 -3' -cf - --null -T - > "$1"
  ls -lh "$1"
}

"$@"
