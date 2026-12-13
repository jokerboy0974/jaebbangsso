# 재빵소 · 동아리 SHIC 교내 빵 자판기 실시간 확인 서비스 (v4)

> "빵 남았나, 창문으로 보고 가요"  
> 라즈베리 파이 5 + Logitech Brio 300이 학교 와이파이로 변화가 있을 때만 자판기 유리창 사진을 Push하고, 전교생은 Vercel Edge CDN을 통해 로그인 없이 접속 리밋 안에서 빵 재고를 눈으로 확인할 수 있는 동아리 **SHIC** 프로젝트입니다.

---

## 핵심 문서

- **[v4 최종 아키텍처 명세서 (`docs/SPEC.md`)](docs/SPEC.md)** — HTTPS Push + 변화 감지 + `?v=frameSeq` 불변 CDN 캐시 + ROI Crop + Upstash Redis 설계
- **[새 에이전트 프롬프트 (`docs/AGENT_PROMPT.md`)](docs/AGENT_PROMPT.md)** — Vercel 배포·파이 현장 설치·관리자 확장을 이어가기 위한 프롬프트 모음
- **[구버전 보관 안내 (`legacy/README.md`)](legacy/README.md)** — 격리된 과거 Firebase·React·자동 재고 분석·Cloudflare 코드 (**절대 import/배포 금지**)

---

## v4 구조 한눈에 보기

- **Cloudflare Tunnel 불필요:** 파이가 일반 HTTPS `POST /api/device/frame`으로 밀어올리므로 학교 방화벽 영향을 덜 받고 외부 인바운드 포트를 열 필요가 없습니다.
- **트래픽·무료 한도 극대화:** 파이는 `MotionGate`로 변화가 생겼을 때만(최소 2초 간격) 이미지를 전송하고 정지 시 30초마다 생존신고만 보냅니다. 학생들은 `GET /api/status`로 번호(`frameSeq`)가 바뀐 걸 확인한 뒤에만 `GET /api/frame?v=<seq>`(`immutable` CDN 캐시)를 받습니다.
- **초상권·헛걸음 방지:** `BREAD_CROP`으로 자판기 유리창만 잘라 보내며, 파이 신호가 90초 이상 끊기면 Stale 경고를 띄웁니다.
- **접속 리밋:** 익명 `HttpOnly` 쿠키 기준 1회 `60초` · 일일 `300초` · 쿨다운 `30초` · KST 평일 `08:00~17:00` 운영 제한.

---

## 테스트 및 빌드 명령

```bash
# 1) 라즈베리 파이 단위 테스트 (camera_preview + pusher)
python -m unittest discover -s edge-pi/tests -v

# 2) Vercel API & 접속 리밋 보안 테스트 (외부 의존성 0개)
npm run test:api

# 3) 웹 대시보드 공개 빌드 및 오프라인 미리보기 빌드
npm --prefix web-dashboard ci
npm --prefix web-dashboard run build:public
npm --prefix web-dashboard run build:preview
```
