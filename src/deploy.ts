import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeDir, writeFile } from './store.ts';

const ROOT = join(import.meta.dirname, '..');

// committed code + committed specs only: uncommitted work never reaches a devbox
function stage(dir: string): string {
  const tmp = mkdtempSync(join(tmpdir(), 'deploy-'));
  for (const [src, dst] of [[ROOT, 'plugin'], [dir, 'store']]) {
    mkdirSync(join(tmp, dst));
    execSync(`git -C "${src}" archive HEAD | tar xf - -C "${join(tmp, dst)}"`);
  }
  writeFile(join(tmp, 'store/.readonly'), '');
  return tmp;
}

function deployHost(tmp: string, host: string): void {
  const SSH = process.env.AGENT_MEMORY_SSH ?? 'ssh';
  // rsync --delete would wipe a real store
  execFileSync(SSH, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, '[ ! -d .agent-memory/.git ] || { echo "~/.agent-memory is a live store, not a deployed copy" >&2; exit 1; }'], { stdio: 'pipe' });
  const rsync = (src: string, dst: string, ...extra: string[]) =>
    execFileSync('rsync', ['-a', '--delete', ...extra, '-e', `${SSH} -o BatchMode=yes -o ConnectTimeout=10`, `${join(tmp, src)}/`, `${host}:${dst}/`], { stdio: 'pipe' });
  rsync('plugin', '.agent-memory-plugin');
  rsync('store', '.agent-memory', '--exclude', 'usage.jsonl');
}

export function deploy(dir: string, hosts: string[]): void {
  if (!hosts.length) {
    const path = join(dir, 'remotes.json');
    hosts = existsSync(path) ? Object.keys(JSON.parse(readFileSync(path, 'utf8'))) : [];
    if (!hosts.length) console.error(`[deploy] no hosts given or in ${path}`);
  }
  const tmp = stage(dir);
  try {
    for (const host of hosts) {
      try {
        deployHost(tmp, host);
        console.error(`[deploy] ${host}: ok`);
      } catch (e) {
        const err = e as Error & { stderr?: Buffer };
        console.error(`[deploy] ${host} failed: ${err.stderr?.toString().trim() || err.message.split('\n')[0]}`);
        process.exitCode = 1;
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) deploy(storeDir(), process.argv.slice(2));
