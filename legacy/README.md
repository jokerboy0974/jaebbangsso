# legacy/ 보관소 안내 (비활성 코드 · 배포/참조 금지)

이 폴더는 동아리 SHIC **재빵소** 프로젝트의 초기 구상 및 구버전 산출물을 보관하기 위해 분리해 둔 영역입니다.
**새 작업이나 새 에이전트 세션에서는 이 폴더의 코드를 활성 서비스로 import하거나 실행·배포하지 마세요.**

## 폴더별 보관 내역

| 폴더 | 보관 대상 | 격리 이유 |
| --- | --- | --- |
| `firebase/` | `.firebaserc`, `firebase.json`, `database.rules.json`, `setup-cloud.sh`, `run-pi.sh`, `web-dashboard.env.example` | 초기 Firebase Realtime Database 및 Google 로그인 구상에서 제외됨 |
| `cloudflare/` | `wrangler.jsonc`, `deploy-site.sh`, `package-site.py`, `DEPLOY.md` | 호스팅 및 접속 리밋 백엔드를 **Vercel + Upstash Redis**로 전환함에 따라 구 Cloudflare Pages 전용 설정 분리 |
| `inventory-pi/` | `analyzer.py`, `main.py`, `server.py`, `generate_sample.py`, `edge-pi/.env.example`, 관련 테스트 | 초기 OpenCV 칸별 ROI 자동 재고 판별기(현재는 **실시간 카메라 영상 송출 전용** 서비스) |
| `inventory-web/` | `App.jsx`, `Site.jsx`, `firebase.js`, `components/`, `assets/`, `styles.css`, `design.css`, 관련 테스트 | 초기 React + Firebase 자동 재고 대시보드(현재 활성 진입점은 `web-dashboard/index.html` + `src/shopfront.js`) |
| `archives/` | `jaebbangso-*.zip`, `school-bread-*.zip`, `jaebbangso-repo.bundle` | 구버전 원격 저장소 기준 패키징 아카이브 및 Git 번들 |

## 주의 사항
- 실제 Raspberry Pi 송출 코드는 루트의 `edge-pi/camera_preview.py`를 기준으로 유지·확장합니다.
- 실제 학생용 웹 화면은 루트의 `web-dashboard/index.html`과 `web-dashboard/src/shopfront.js`를 기준으로 유지·확장합니다.
- 향후 Vercel + Upstash Redis 전환 명세는 `docs/SPEC.md`를 참고하세요.
