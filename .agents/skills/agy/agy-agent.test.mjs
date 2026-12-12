import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const skill = import.meta.dirname;
const fixture = (name) => path.join(skill, 'fixtures', name);
const DENIED_STDERR =
  'jetski: no output produced — a tool required the "read_file" permission that headless mode cannot prompt for, so it was auto-denied.\n';
const STUB = `#!/usr/bin/env node
const fs = require('node:fs');
const plan = JSON.parse(process.env.AGY_STUB_PLAN);
const calls = process.env.AGY_STUB_CALLS;
const index = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\\n').filter(Boolean).length : 0;
fs.appendFileSync(calls, JSON.stringify(process.argv.slice(2)) + '\\n');
const step = plan[index];
if (step.touch) fs.appendFileSync(step.touch, 'changed by the run\\n');
process.stdout.write(fs.readFileSync(step.events));
process.stderr.write(step.stderr ?? '');
process.exitCode = step.exit ?? 0;
`;

const roots = [];
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function run(plan, { agy = true, brief } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-agent-'));
  roots.push(root);
  const bin = path.join(root, 'bin');
  const work = path.join(root, 'work');
  const out = path.join(root, 'out');
  fs.mkdirSync(bin);
  fs.mkdirSync(work);
  if (agy) fs.writeFileSync(path.join(bin, 'agy'), STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(work, 'package.json'), '{}\n');
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: work });
  git('init', '-q');
  git('add', 'package.json');
  git('commit', '-qm', 'init');
  const calls = path.join(root, 'calls.jsonl');
  const child = spawnSync(
    process.execPath,
    [
      path.join(skill, 'agy-agent.mjs'),
      '--cwd',
      work,
      '--out',
      out,
      ...(brief ? ['--brief', path.join(root, brief)] : ['--prompt', 'Review the change.']),
      '--model',
      'gemini-4-neon-low',
      '--time',
      '10m',
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: agy ? `${bin}${path.delimiter}${process.env.PATH}` : bin,
        AGY_STUB_PLAN: JSON.stringify(plan.map((step) => ({ ...step, events: fixture(step.events), touch: step.touch && path.join(work, step.touch) }))),
        AGY_STUB_CALLS: calls,
      },
    },
  );
  const lines = child.stdout.trim().split('\n');
  return {
    status: child.status,
    summary: JSON.parse(lines.at(-1)),
    calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [],
    out,
  };
}

const denial = { events: 'denied-read-git.jsonl', stderr: DENIED_STDERR };
const gitStep = { tool: 'read_file', path: '/workspace/zotlit-repo/.git' };

test('a denied read of .git is continued in the same conversation and ends with the report', () => {
  const { status, summary, calls, out } = run([{ ...denial, touch: 'package.json' }, { events: 'report.jsonl' }]);
  assert.equal(status, 0);
  assert.equal(summary.outcome, 'report');
  assert.equal(summary.attempts, 2);
  assert.deepEqual(summary.denied, [gitStep]);
  assert.deepEqual(summary.changed, ['package.json']);
  assert.equal(summary.conversation, '5506b054-d26c-431a-9297-2f4fa9de8813');
  assert.match(fs.readFileSync(summary.report, 'utf8'), /^## Findings/);
  const followUp = calls[1];
  assert.equal(followUp[followUp.indexOf('--conversation') + 1], summary.conversation);
  assert.match(followUp[followUp.indexOf('-p') + 1], /read_file of \/workspace\/zotlit-repo\/\.git/);
  for (const call of calls) {
    assert.equal(call[call.indexOf('--settings') + 1], path.join(skill, 'guard.json'));
    assert.equal(call[call.indexOf('--output-format') + 1], 'stream-json');
    assert.match(call[call.indexOf('--print-timeout') + 1], /^\d+s$/);
  }
  const events = fs.readFileSync(path.join(out, 'events.jsonl'), 'utf8').trim().split('\n');
  assert.equal(events.filter((line) => JSON.parse(line).event === 'result').length, 2);
});

test('three denials in a row end as denied, with each denied step', () => {
  const { status, summary, calls } = run([denial, denial, denial]);
  assert.equal(summary.outcome, 'denied');
  assert.equal(status, 3);
  assert.equal(calls.length, 3);
  assert.equal(summary.attempts, 3);
  assert.deepEqual(summary.denied, [gitStep, gitStep, gitStep]);
  assert.equal(summary.report, null);
});

test('the time limit ends the run with its own outcome', () => {
  const { status, summary, calls } = run([{ events: 'print-timeout.jsonl', exit: 3 }]);
  assert.equal(summary.outcome, 'timeout');
  assert.equal(status, 4);
  assert.equal(calls.length, 1);
  assert.deepEqual(summary.changed, []);
});

test('a PATH with no agy ends the run with its own outcome and the system message', () => {
  const { status, summary } = run([], { agy: false });
  assert.equal(summary.outcome, 'unavailable');
  assert.equal(status, 6);
  assert.match(summary.cause, /^agy did not start: spawn agy ENOENT/);
  assert.equal(summary.attempts, 1);
});

test('an agy that exits 0 with no result ends the run with an error that says so', () => {
  const { status, summary, calls } = run([{ events: 'no-result.jsonl' }]);
  assert.equal(summary.outcome, 'error');
  assert.equal(status, 1);
  assert.equal(summary.cause, 'agy ended with no result (exit 0)');
  assert.equal(calls.length, 1);
});

test('an unreadable brief ends the run with an error that names it, and agy does not start', () => {
  const { status, summary, calls } = run([{ events: 'report.jsonl' }], { brief: 'missing-brief.md' });
  assert.equal(summary.outcome, 'error');
  assert.equal(status, 1);
  assert.match(summary.cause, /ENOENT.*missing-brief\.md/);
  assert.equal(calls.length, 0);
});
