#!/usr/bin/env bash
set -euo pipefail
public_port="${BREAD_PUBLIC_PORT:-8082}"
if ! [[ "$public_port" =~ ^[0-9]+$ ]] || (( public_port < 1 || public_port > 65535 )); then
  echo 'BREAD_PUBLIC_PORT must be a valid TCP port.' >&2
  exit 1
fi
if ! command -v cloudflared >/dev/null; then
  echo 'cloudflared가 필요합니다. Raspberry Pi OS용 공식 설치 안내: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/' >&2
  exit 1
fi

health_headers=()
if [[ -n "${BREAD_DEVICE_TOKEN:-}" ]]; then
  health_headers=(-H "X-Device-Token: $BREAD_DEVICE_TOKEN")
fi

curl -fSs --max-time 5 "${health_headers[@]}" "http://127.0.0.1:$public_port/api/health" | python3 -c 'import json,sys; state=json.load(sys.stdin); sys.exit(0 if state.get("read_only") is True else "읽기 전용 포트가 아닙니다. 기본 포트 8082를 사용하세요.")'

if [[ -n "${VERCEL_REGISTER_URL:-}" && -n "${BREAD_DEVICE_TOKEN:-}" ]]; then
  echo '터널을 시작하고 새 주소를 Vercel 서버에 자동 등록합니다. 종료: Ctrl+C'
  registered=0
  cloudflared tunnel --protocol http2 --url "http://127.0.0.1:$public_port" 2>&1 | while IFS= read -r line; do
    printf '%s\n' "$line"
    if [[ "$registered" == 0 && "$line" =~ (https://[a-zA-Z0-9-]+\.trycloudflare\.com) ]]; then
      tunnel_url="${BASH_REMATCH[1]}"
      registered=1
      if curl -fsS --max-time 10 -X POST \
        -H "Authorization: Bearer $BREAD_DEVICE_TOKEN" \
        -H 'Content-Type: application/json' \
        -d "{\"tunnelUrl\":\"$tunnel_url\"}" \
        "$VERCEL_REGISTER_URL" >/dev/null; then
        echo "[SHIC] Vercel 서버에 터널 주소 자동 등록 완료: $tunnel_url"
      else
        echo "[SHIC] 경고: 터널 주소 자동 등록 실패 ($tunnel_url). VERCEL_REGISTER_URL과 토큰을 확인하세요." >&2
      fi
    fi
  done
  exit "${PIPESTATUS[0]}"
fi

echo '읽기 전용 카메라 서버를 공유합니다. 출력되는 https://...trycloudflare.com 주소를 Vercel 서버(또는 테스트용 /snapshot.jpg, /stream.mjpg)에 연결하세요.'
echo '임시 주소는 재실행하면 바뀔 수 있습니다. 자동 등록을 쓰려면 VERCEL_REGISTER_URL과 BREAD_DEVICE_TOKEN을 설정하세요. 종료: Ctrl+C'
exec cloudflared tunnel --protocol http2 --url "http://127.0.0.1:$public_port"
