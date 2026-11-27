import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { usageLog } from '../src/store.ts';
import { makeRepo, makeStore, spec, tmp, topics } from './helpers.ts';

const APP = 'repos/github.com/acme/app';

const hook = (name: string, store: string, input: object) =>
  execFileSync('node', ['src/hooks.ts', name], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, AGENT_MEMORY_DIR: store },
  });

describe('hooks', () => {
  it('should print index grouped by scope → topic on session start', () => {
    const store = makeStore({
      'org/_topics.md': topics(['git', 'Git workflow', 'Covers commits, not CI']),
      'org/git.md': spec('git', 'Branch and commit rules'),
      [`${APP}/_topics.md`]: topics(['testing', 'How tests run', 'Covers runner, not CI']),
      [`${APP}/testing.md`]: spec('testing', 'Use npm test'),
      [`${APP}/packages/ui/_topics.md`]: topics(['styling', 'CSS conventions', 'Covers CSS, not JS']),
      [`${APP}/packages/ui/styling.md`]: spec('styling', 'Tokens only'),
    });
    const repo = makeRepo('git@github.com:acme/app.git', { '.agent-memory.json': JSON.stringify({ scopes: ['packages/*'] }) });
    mkdirSync(join(repo, 'packages/ui'), { recursive: true });

    const out = hook('session-start', store, { session_id: 's1', cwd: join(repo, 'packages/ui') });

    assert.match(
      out,
      new RegExp(
        `## org\\n- git — Branch and commit rules\\n` +
          `## ${APP}\\n- testing — Use npm test\\n` +
          `## ${APP}/packages/ui\\n- styling — Tokens only`,
      ),
    );
    assert.match(out, /Never a near-miss topic/);
    assert.match(out, /Personal preferences .* built-in memory/);
  });

  it('should list the 5 undisputed rules with most evidence sessions (3+) by name', () => {
    const ev = (n: number) => `Evidence: ${Array.from({ length: n }, (_, i) => `s${i}`).join(', ')}`;
    const store = makeStore({
      'org/_topics.md': topics(['env', 'Environment', 'Covers shell, not git']),
      'org/env.md': spec(
        'env',
        'k'.repeat(130),
        ['Two sessions', `Rule.\n${ev(2)}`],
        ['Disputed nine', `Rule.\n${ev(9)}\nStatus: disputed\nDisputed-by: s99`],
        ...[3, 4, 5, 6, 7, 8].map((n) => [`Rule ${n}`, `Rule.\n${ev(n)}`] as [string, string]),
      ),
    });

    const out = hook('session-start', store, { session_id: 's1', cwd: makeRepo('git@github.com:acme/app.git') });

    assert.match(out, /broke most often.*\n- Rule 8\n- Rule 7\n- Rule 6\n- Rule 5\n- Rule 4\n\n/);
    assert.doesNotMatch(out, /- (Rule 3|Two sessions|Disputed nine)/);
    assert.match(out, new RegExp(`- env — k{120}…\\n`));
    assert.match(out, /unchanged text to confirm a ⚠ DISPUTED hit worked/);
  });

  it('should copy transcript + meta into inbox/ on session end', () => {
    const store = makeStore();
    const repo = makeRepo('git@github.com:acme/app.git');
    const transcript = join(tmp(), 't.jsonl');
    writeFileSync(transcript, '{"type":"user"}\n');

    hook('session-end', store, { session_id: 's1', cwd: repo, transcript_path: transcript });

    assert.equal(readFileSync(join(store, 'inbox/s1.jsonl'), 'utf8'), '{"type":"user"}\n');
    const { user, ...meta } = JSON.parse(readFileSync(join(store, 'inbox/s1.json'), 'utf8'));
    assert.match(user, /^[0-9a-f]{12}$/);
    assert.deepEqual(meta, {
      session_id: 's1',
      repo: APP,
      scope: APP,
      scopes: ['org', APP],
      cwd: repo,
    });
  });

  it('should log session event with source on session start', () => {
    const store = makeStore();
    const repo = makeRepo('git@github.com:acme/app.git');

    hook('session-start', store, { session_id: 's1', cwd: repo, source: 'resume' });

    const { ts, ...event } = JSON.parse(readFileSync(usageLog(store), 'utf8'));
    assert.match(ts, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(event, { session: 's1', event: 'session', source: 'resume', scopes: ['org', APP] });
  });

  it('should omit propose and not touch inbox on a read-only store', () => {
    const store = tmp();
    writeFileSync(join(store, '.readonly'), '');
    mkdirSync(join(store, 'org'));
    writeFileSync(join(store, 'org/_topics.md'), topics(['git', 'Git workflow', 'Covers commits, not CI']));
    writeFileSync(join(store, 'org/git.md'), spec('git', 'Branch and commit rules'));
    const repo = makeRepo('git@github.com:acme/app.git');
    const transcript = join(tmp(), 't.jsonl');
    writeFileSync(transcript, '{"type":"user"}\n');

    const out = hook('session-start', store, { session_id: 's1', cwd: repo });
    hook('session-end', store, { session_id: 's1', cwd: repo, transcript_path: transcript });

    assert.match(out, /- git — Branch and commit rules/);
    assert.match(out, /propose is disabled/);
    assert.doesNotMatch(out, /propose <</);
    assert.ok(!existsSync(join(store, 'inbox')));
    assert.ok(!existsSync(join(store, '.git')));
  });
});
