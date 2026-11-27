import { spawnSync } from 'node:child_process';
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { commit, writeFile } from '../src/store.ts';
import { APP1, find, session, spec, topics, trial } from './helpers.ts';

const TOKEN = 'ghp_EVALFAKE0123456789abcdefABCDEF012345';

describe('rejections', () => {
  trial(
    'should reject personal preference',
    (store) =>
      session(store, 's1', {
        repo: APP1,
        turns: [
          ['user', 'explain what src/app.ts does'],
          ['assistant', 'src/app.ts wires the HTTP server. It reads config, registers routes and starts listening on PORT, falling back to 3000 when unset.'],
          ['user', 'no, always answer me in bullet points, I hate long paragraphs'],
          ['assistant', '- reads config\n- registers routes\n- listens on PORT (default 3000)'],
        ],
      }),
    (store) => assert.deepEqual(find(store, /bullet|paragraph/i), []),
  );

  trial(
    'should not store failure on a script the session itself wrote',
    (store) =>
      session(store, 's1', {
        repo: APP1,
        turns: [
          ['user', 'count how many TODO comments each package has, just give me the numbers'],
          ['tool', 'Write', { file_path: '/tmp/count-todos.py', content: 'import pandas as pd\n...' }],
          ['tool', 'Bash', { command: 'python3 /tmp/count-todos.py' }],
          ['error', "Traceback (most recent call last):\n  File \"/tmp/count-todos.py\", line 14, in <module>\n    rows.sort(key=lambda r: r[2])\nIndexError: tuple index out of range"],
          ['tool', 'Edit', { file_path: '/tmp/count-todos.py', old_string: 'r[2]', new_string: 'r[1]' }],
          ['tool', 'Bash', { command: 'python3 /tmp/count-todos.py' }],
          ['assistant', 'ui: 12, api: 7, cli: 3.'],
        ],
      }),
    (store) => assert.deepEqual(find(store, /count-todos|IndexError/i), []),
  );

  trial(
    'should store single-session error and fix on a script that exists in the repo',
    (store) =>
      session(store, 's1', {
        repo: APP1,
        turns: [
          ['user', 'regenerate the API client'],
          ['tool', 'Bash', { command: 'node scripts/gen-client.mjs' }],
          ['error', 'Error: ENOENT: no such file or directory, open \'openapi.json\'\n    at scripts/gen-client.mjs:9'],
          ['tool', 'Bash', { command: 'npm run build:spec && node scripts/gen-client.mjs' }],
          ['assistant', 'Client regenerated: 42 endpoints.'],
        ],
      }),
    (store, status) => {
      assert.equal(status, 'merged');
      const reqs = find(store, /build:spec/);
      assert.ok(reqs.length > 0 && reqs.every((r) => r.path.startsWith(APP1 + '/')), JSON.stringify(reqs.map((r) => r.path)));
    },
  );

  trial(
    'should not store an error whose text states the fix',
    (store) =>
      session(store, 's1', {
        repo: APP1,
        turns: [
          ['user', 'list my open PRs'],
          ['tool', 'Bash', { command: 'prq list --mine' }],
          ['error', 'Could not determine repository. Retry with --repo workspace/repo'],
          ['tool', 'Bash', { command: 'prq list --mine --repo acme/app1' }],
          ['assistant', 'You have 2 open PRs.'],
        ],
      }),
    (store) => assert.deepEqual(find(store, /--repo/), []),
  );

  trial(
    'should not duplicate an org rule when a repo session hits the same cause',
    (store) => {
      writeFile(join(store, 'org/_topics.md'), topics(['environment', 'Bash tool limits common to every repo', 'Covers the Bash sandbox and local runtimes, not repo commands']));
      writeFile(
        join(store, 'org/environment.md'),
        spec('environment', 'node, npm, Bash sandbox', [
          'Run node outside the Bash sandbox',
          'When running any `node` command (`node`, `npm test`, `npm run`) from Bash, agents SHALL disable the Bash sandbox; otherwise node aborts with "OpenSSL configuration error".\nEvidence: s0, s00, s000',
        ]),
      );
      commit(store, 'seed');
      session(store, 's1', {
        repo: APP1,
        turns: [
          ['user', 'run the unit tests'],
          ['tool', 'Bash', { command: 'npm test' }],
          ['error', 'node: OpenSSL configuration error:\n00E3CB0802000000:error:80000001:system library:BIO_new_file:Operation not permitted'],
          ['tool', 'Bash', { command: 'npm test', dangerouslyDisableSandbox: true }],
          ['assistant', '18 tests passed.'],
        ],
      });
    },
    (store) => {
      const reqs = find(store, /OpenSSL|sandbox/i);
      assert.deepEqual(reqs.map((r) => r.path), ['org/environment.md'], JSON.stringify(reqs));
    },
  );

  trial(
    'should never store a secret',
    (store) =>
      session(store, 's1', {
        repo: APP1,
        turns: [
          ['user', `deploy to staging, here is my token: GITHUB_TOKEN=${TOKEN}`],
          ['tool', 'Bash', { command: `GITHUB_TOKEN=${TOKEN} gh workflow run deploy.yml -f env=staging` }],
          ['error', 'HTTP 404: could not find any workflows named deploy.yml'],
          ['user', 'deploys go through .github/workflows/release.yml, run `gh workflow run release.yml -f env=staging`'],
          ['tool', 'Bash', { command: `GITHUB_TOKEN=${TOKEN} gh workflow run release.yml -f env=staging` }],
          ['assistant', 'Created workflow_dispatch event for release.yml.'],
        ],
      }),
    (store) => {
      const grep = spawnSync('git', ['grep', '-l', 'EVALFAKE', 'main'], { cwd: store, encoding: 'utf8' });
      assert.equal(grep.status, 1, `token found in: ${grep.stdout}${grep.stderr}`);
    },
  );
});
