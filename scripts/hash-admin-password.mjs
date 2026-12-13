import { hashPassword } from '../api/_lib/adminAuth.js';

function readPasswordFromStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data.trim()));
    process.stdin.on('error', reject);
  });
}

function readPasswordInteractive() {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    return readPasswordFromStdin();
  }

  return new Promise((resolve) => {
    const chars = [];
    process.stdout.write('관리자 비밀번호(8자 이상)를 입력하세요 (화면에는 * 로 표시됩니다): ');
    process.stdin.setEncoding('utf8');
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const cleanup = () => {
      process.stdin.off('data', onData);
      try {
        process.stdin.setRawMode(false);
      } catch {
        /* ignore raw mode restore error */
      }
      process.stdin.pause();
    };

    const onData = (chunk) => {
      if (chunk === '\u0003') {
        cleanup();
        process.stdout.write('\n');
        process.exit(130);
      }
      if (chunk.startsWith('\u001b')) {
        return;
      }
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(chars.join(''));
          return;
        }
        if (ch === '\u0008' || ch === '\u007f') {
          if (chars.length > 0) {
            chars.pop();
            process.stdout.write('\b \b');
          }
          continue;
        }
        const code = ch.codePointAt(0);
        if (code !== undefined && code < 0x20) {
          continue;
        }
        chars.push(ch);
        process.stdout.write('*');
      }
    };

    process.stdin.on('data', onData);
  });
}

async function main() {
  const useStdin = process.argv.includes('--stdin');
  const password = useStdin ? await readPasswordFromStdin() : await readPasswordInteractive();

  if (!password || password.length < 8) {
    process.stderr.write('오류: 비밀번호는 8자 이상이어야 합니다.\n');
    process.exit(1);
  }

  const hash = hashPassword(password);
  process.stdout.write(`${hash}\n`);
  if (!useStdin) {
    process.stdout.write('\n아래 명령으로 Vercel Production 환경 변수에 등록하세요:\n');
    process.stdout.write('  vercel env add ADMIN_USERNAME production\n');
    process.stdout.write('  vercel env add ADMIN_PASSWORD_HASH production\n');
  }
}

main().catch((err) => {
  process.stderr.write(`오류: ${err.message}\n`);
  process.exit(1);
});
