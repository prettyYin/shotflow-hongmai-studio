#!/bin/zsh
set -e
cd "${0:A:h}"
export PATH="/opt/homebrew/opt/ffmpeg-full/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
url=http://127.0.0.1:3263
function jingce_is_ready() {
  curl -fsS --max-time 2 "$url/api/studio/version" 2>/dev/null | grep -q '"version":"12\.'
}
if ! jingce_is_ready; then
  mkdir -p data-shotflow
  if ! lsof -tiTCP:3263 -sTCP:LISTEN >/dev/null; then
    nohup node studio-v11.js >>data-shotflow/studio-v11.log 2>&1 </dev/null &
  fi
  for attempt in {1..60}; do jingce_is_ready && break; sleep 1; done
fi
jingce_is_ready || { echo '镜策启动失败，请查看 data-shotflow/studio-v11.log'; exit 1; }
open "$url/"
