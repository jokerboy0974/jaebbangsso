# 새 에이전트 이어가기용 프롬프트 가이드 (재빵소 · SHIC v4 최종 구조)

이 문서는 **v4 Push 아키텍처 핵심 구현이 모두 완료된** 작업 폴더(`c:\Users\dugi\Desktop\자판기`)에서 새 에이전트에게 **Vercel/Upstash 배포, 라즈베리 파이 현장 설치·튜닝, 또는 관리자 기능 추가**를 맡길 때 사용합니다.

---

## 1. 새 에이전트 마스터 프롬프트 (배포 · 현장 검증 · 고도화용)

```text
너는 동아리 SHIC에서 교내 빵 자판기 실시간 확인 웹 서비스 '재빵소'를 함께 마무리하는 전담 개발 에이전트야.
작업 폴더(`c:\Users\dugi\Desktop\자판기`)에는 v4 최종 아키텍처(HTTPS Push + 변화 감지 + 불변 CDN 캐시 `?v=frameSeq` + ROI Crop + Upstash Redis 접속 리밋 + 학생 화면)가 이미 구현되어 있어.

[현재 구현된 v4 구조 요약]
1. 파이 업로더 (`edge-pi/pusher.py`): 자판기 유리창 ROI Crop(`BREAD_CROP`), MotionGate 변화 감지(변화 시 최소 2초 간격 Push, 정지 시 30초 heartbeat), KST 야간 슬립, USB 오류 자동 재연결.
2. Vercel API + Upstash Redis (`api/`):
   - `POST /api/device/frame`: `BREAD_DEVICE_TOKEN` 검증 후 JPEG 저장 + heartbeat 처리.
   - `GET /api/status`: 2초 CDN 캐시(`s-maxage=2`), `frameSeq`, `stale`(90초) 반환.
   - `POST /api/watch`: 동일 출처 + 빈 JSON, 익명 HttpOnly 쿠키 기반 1회 60초·일일 300초·쿨다운 30초 제어.
   - `GET /api/frame?v=<seq>`: `cross-site` 차단 및 `immutable` 캐시 응답.
   - `ALL /api/admin/*`: 현재 `403` 차단.
3. 학생 웹 (`web-dashboard/`): `settingsDialog`·`localStorage` 제거, 2초 상태 폴링 후 `frameSeq` 변경 시에만 `Image()` 더블버퍼링으로 교체.

[먼저 읽어야 할 파일]
1. `README.md`
2. `docs/SPEC.md`
3. `edge-pi/pusher.py`, `api/watch.js`, `web-dashboard/src/shopfront.js`

[절대 금지 규칙]
- `legacy/` 폴더 코드(Firebase, React, OpenCV 재고 분석, 구 Cloudflare 설정)를 부활시키지 마라.
- `VITE_*` 또는 클라이언트에 비밀값(`BREAD_DEVICE_TOKEN`, `UPSTASH_REDIS_REST_TOKEN`, `WATCH_TOKEN_SECRET`)을 노출하지 마라.
- 실제 장비·학교 Wi-Fi에서 확인하지 않은 결과를 현장 검증 완료로 보고하지 마라.

지금부터 내가 요청하는 배포/현장 튜닝/관리자 기능 작업을 위 파일들을 확인한 뒤 진행해 줘.
```

---

## 2. 상황별 단축 프롬프트

### A. Vercel + Upstash Redis 실제 배포 도와줘
```text
`docs/SPEC.md`와 `vercel.json`, `api/` 폴더를 확인하고 Vercel 배포 및 Upstash Redis 연결 절차를 진행해 줘. 먼저 `npm run test:api`와 `npm run build` 상태를 확인한 뒤, 내가 Vercel 대시보드에 입력할 환경 변수 목록과 배포 후 `/api/status`, `/api/device/frame` 검증 명령을 안내해 줘.
```

### B. 라즈베리 파이 현장 `BREAD_CROP` 설정 & 부팅 자동 실행 도와줘
```text
`docs/SPEC.md`, `edge-pi/pusher.py`, `scripts/run-pusher.sh`, `docs/systemd/jaebbangso-pusher.service`를 기준으로 Raspberry Pi 5 + Logitech Brio 300 현장 설치 순서를 안내해 줘. `8081` 로컬 점검으로 자판기 유리창 좌표(`BREAD_CROP`)를 잡는 방법과 systemd 등록 명령을 정리해 줘.
```

### C. 관리자 설정·인증 기능 추가하기
```text
`docs/SPEC.md`와 `api/admin/[...slug].js`를 보고 실제 관리자 ID/비밀번호 인증과 `/#admin` 운영 설정(운영 시간, 휴교일 `closedDates`, 카메라 ON/OFF)을 Upstash Redis `jb:settings`와 연동하는 계획을 먼저 세워서 보여줘.
```
