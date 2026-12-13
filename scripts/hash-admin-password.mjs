import { spawnSync } from 'node:child_process';
import readline from 'node:readline';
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

function readLineInteractive(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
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

function setVercelEnv(name, value) {
  const result = spawnSync(
    'vercel',
    ['env', 'add', name, '--environment', 'production', '--sensitive', '--force', '--yes'],
    {
      input: value,
      encoding: 'utf8',
      stdio: ['pipe', 'inherit', 'inherit'],
      shell: process.platform === 'win32',
    }
  );
  if (result.status !== 0) {
    throw new Error(`${name} Vercel 환경 변수 등록에 실패했습니다.`);
  }
}

async function main() {
  const useStdin = process.argv.includes('--stdin');
  const setVercel = process.argv.includes('--set-vercel');

  if (setVercel) {
    const username = await readLineInteractive('관리자 아이디를 입력하세요 (예: shic): ');
    if (!username) {
      process.stderr.write('오류: 관리자 아이디를 입력해 주세요.\n');
      process.exit(1);
    }
    const password = await readPasswordInteractive();
    if (!password || password.length < 8) {
      process.stderr.write('오류: 비밀번호는 8자 이상이어야 합니다.\n');
      process.exit(1);
    }
    const hash = hashPassword(password);
    setVercelEnv('ADMIN_USERNAME', username);
    setVercelEnv('ADMIN_PASSWORD_HASH', hash);
    process.stdout.write('\nVercel Production에 ADMIN_USERNAME / ADMIN_PASSWORD_HASH 등록을 완료했습니다.\n');
    process.stdout.write('반영을 위해 아래 명령으로 프로덕션을 한 번 재배포하세요:\n');
    process.stdout.write('  vercel deploy --prod --yes\n');
    return;
  }

  const password = useStdin ? await readPasswordFromStdin() : await readPasswordInteractive();

  if (!password || password.length < 8) {
    process.stderr.write('오류: 비밀번호는 8자 이상이어야 합니다.\n');
    process.exit(1);
  }

  const hash = hashPassword(password);
  process.stdout.write(`${hash}\n`);
  if (!useStdin) {
    process.stdout.write('\n또는 복사·붙여넣기 없이 바로 등록하려면 아래 명령을 실행하세요:\n');
    process.stdout.write('  npm run admin:setup\n');
  }
}

main().catch((err) => {
  process.stderr.write(`오류: ${err.message}\n`);
  process.exit(1);
});
