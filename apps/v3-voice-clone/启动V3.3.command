#!/bin/zsh
cd "${0:A:h}"
export VIDEO_FISSION_PORT=3250
export HF_HUB_DISABLE_XET=1
node server.js &
server_pid=$!
sleep 1
open "http://127.0.0.1:3250/?v=3.3.0-voice-clone-studio"
wait "$server_pid"
