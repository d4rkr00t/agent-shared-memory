import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deploy } from '../src/deploy.ts';
import { writeFile } from '../src/store.ts';
import { makeStore, spec, tmp } from './helpers.ts';

// Fake ssh: per-host fake HOME under one root, drops -o options; host "down" fails.
function fakeSsh(): string {
  const root = tmp();
  const bin = join(tmp(), 'ssh');
  writeFile(
    bin,
    `#!/bin/sh
while [ "$1" = -o ]; do shift 2; done
h=$1; shift
[ "$h" = down ] && { echo "ssh: connect to host down port 22: Connection refused" >&2; exit 255; }
mkdir -p ${JSON.stringify(root)}/$h && cd ${JSON.stringify(root)}/$h && exec sh -c "$*"
`,
  );
  chmodSync(bin, 0o755);
  process.env.AGENT_MEMORY_SSH = bin;
  return root;
}

describe('deploy', () => {
  afterEach(() => mock.restoreAll());

  it('should copy plugin and read-only store snapshot to each host and continue past a failed host', () => {
    const root = fakeSsh();
    const store = makeStore({ 'org/git.md': spec('git', 'Branch rules'), 'remotes.json': JSON.stringify({ down: '', box: '' }) });
    writeFile(join(root, 'box/.agent-memory/stale.md'), 'old');
    writeFile(join(root, 'box/.agent-memory/usage.jsonl'), '{}\n');
    const logged = mock.method(console, 'error', () => {});

    deploy(store, []);

    const home = join(root, 'box');
    assert.deepEqual(logged.mock.calls.map((c) => String(c.arguments[0]).split(':')[0]), ['[deploy] down failed', '[deploy] box']);
    assert.ok(existsSync(join(home, '.agent-memory-plugin/src/hooks.ts')));
    assert.equal(readFileSync(join(home, '.agent-memory/org/git.md'), 'utf8'), spec('git', 'Branch rules'));
    assert.ok(existsSync(join(home, '.agent-memory/.readonly')));
    assert.ok(!existsSync(join(home, '.agent-memory/stale.md')));
    assert.ok(!existsSync(join(home, '.agent-memory/.git')));
    assert.ok(existsSync(join(home, '.agent-memory/usage.jsonl')));
    process.exitCode = 0;
  });

  it('should refuse to overwrite a live store on the host', () => {
    const root = fakeSsh();
    writeFile(join(root, 'box/.agent-memory/.git/HEAD'), 'ref: refs/heads/main\n');
    const logged = mock.method(console, 'error', () => {});

    deploy(makeStore(), ['box']);

    assert.match(String(logged.mock.calls[0].arguments[0]), /box failed: .*live store/);
    assert.ok(!existsSync(join(root, 'box/.agent-memory-plugin')));
    process.exitCode = 0;
  });
});
