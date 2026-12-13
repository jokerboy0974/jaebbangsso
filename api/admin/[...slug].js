import { sendJson } from '../_lib/policy.js';

export default function handler(_req, res) {
  return sendJson(
    res,
    403,
    { ok: false, message: '관리자 기능은 아직 활성화되지 않았습니다.' },
    { 'Cache-Control': 'no-store' }
  );
}
