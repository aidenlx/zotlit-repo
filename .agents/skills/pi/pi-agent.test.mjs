import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const skill = import.meta.dirname;
const PI = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
const plan = JSON.parse(process.env.PI_STUB_PLAN);
const args = process.argv.slice(2);
if (args[0] === 'auth') {
  const ready = plan.auth !== 'not_ready';
  console.log(JSON.stringify({ status: ready ? 'ready' : 'not_ready', provider: 'deepseek' }));
  process.exit(ready ? 0 : 1);
}
fs.appendFileSync(process.env.PI_STUB_CALLS, JSON.stringify(args) + '\\n');
if (!fs.fstatSync(0).isCharacterDevice()) throw new Error('stdin is open');
const sessions = args[args.indexOf('--session-dir') + 1];
fs.mkdirSync(sessions, { recursive: true });
if (!args.includes('--session')) fs.writeFileSync(path.join(sessions, 'one.jsonl'), '{}\\n');
for (const command of plan.run ?? []) execSync(command, { stdio: 'ignore' });
if (plan.holdStdout) {
  const holder = require('node:child_process').spawn('sleep', ['20'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] });
  fs.writeFileSync(plan.holdStdout, String(holder.pid));
  holder.unref();
}
process.stdout.write((plan.first ?? '') + fs.readFileSync(plan.events));
process.stderr.write(plan.stderr ?? '');
if (plan.hang) setInterval(() => {}, 1000);
else process.exitCode = plan.exit ?? 0;
`;
const MISE = '#!/bin/sh\necho "~/work: untrusted"\n';
const GATE = `import fs from 'node:fs';
const file = process.env.GATE_STUB;
const left = Number(fs.readFileSync(file, 'utf8'));
if (Number.isNaN(left)) throw new Error('broken probe');
fs.writeFileSync(file, String(left - 1));
console.log(left > 0 ? 'Memory Gate: closed: 24 of 24 CPU slots in use.' : 'Memory Gate: open.');
process.exit(left > 0 ? 75 : 0);
`;

const roots = [];
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function setUp(plan, { pi = true, gateClosedFor } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-agent-')));
  roots.push(root);
  const at = (...names) => path.join(root, ...names);
  fs.mkdirSync(at('bin'));
  fs.mkdirSync(at('work'));
  if (pi) fs.writeFileSync(at('bin', 'pi'), PI, { mode: 0o755 });
  fs.writeFileSync(at('bin', 'mise'), MISE, { mode: 0o755 });
  fs.writeFileSync(at('work', 'package.json'), '{}\n');
  fs.writeFileSync(at('work', 'mine.txt'), 'changed before the run\n');
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: at('work') });
  git('init', '-q');
  git('add', 'package.json');
  git('commit', '-qm', 'init');
  if (gateClosedFor !== undefined) {
    const gate = at('zotlit-repo/packages/scripts/scripts/memory-gate.ts');
    fs.mkdirSync(path.dirname(gate), { recursive: true });
    fs.writeFileSync(gate, GATE);
    fs.writeFileSync(at('gate-count'), String(gateClosedFor));
  }
  const env = {
    ...process.env,
    PATH: pi ? `${at('bin')}${path.delimiter}${process.env.PATH}` : at('bin'),
    PI_STUB_PLAN: JSON.stringify({ ...plan, events: path.join(skill, 'fixtures', `${plan.events ?? 'report'}.jsonl`) }),
    PI_STUB_CALLS: at('calls.jsonl'),
    GATE_STUB: at('gate-count'),
  };
  const args = [path.join(skill, 'pi-agent.mjs'), '--cwd', at('work'), '--out', at('out')];
  const read = (child) => ({
    status: child.status,
    summary: JSON.parse(child.stdout.trim().split('\n').at(-1)),
    calls: fs.existsSync(at('calls.jsonl')) ? fs.readFileSync(at('calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [],
  });
  const run = (...more) => read(spawnSync(process.execPath, [...args, '--prompt', 'Do the task.', '--time', '1m', ...more], { encoding: 'utf8', env }));
  return { at, args, env, read, run };
}

const valueOf = (call, name) => call[call.indexOf(name) + 1];

test('a finished run gives its report, its changes and its cost', () => {
  const box = setUp({
    first: `${JSON.stringify({ type: 'tool_execution_start', toolName: 'bash', args: { command: `echo ${'a'.repeat(400)}` } })}\n`,
    run: ['echo x >> package.json', 'echo y > new.txt', 'git add new.txt', 'git -c user.name=t -c user.email=t@t commit -qm "add new"', 'echo z > left.txt'],
  });
  const { status, summary, calls } = box.run();
  assert.equal(status, 0);
  assert.equal(summary.outcome, 'report');
  assert.equal(summary.cause, null);
  assert.equal(summary.brief, null);
  assert.ok(Math.abs(Date.parse(summary.started) - Date.now()) < 60_000);
  assert.match(fs.readFileSync(summary.report, 'utf8'), /Thu Dec 17/);
  assert.deepEqual(summary.changed, ['left.txt', 'package.json']);
  assert.equal(summary.commits.length, 1);
  assert.match(summary.commits[0], /^[0-9a-f]+ add new$/);
  assert.deepEqual(summary.outside, ['/workspace/elsewhere/notes.md']);
  assert.deepEqual(summary.left, []);
  assert.equal(summary.turns, 2);
  assert.ok(summary.costUsd > 0);
  assert.ok(summary.contextTokens > 4_000);
  assert.equal(summary.session, box.at('out/sessions/one.jsonl'));
  assert.equal(valueOf(calls[0], '--mode'), 'json');
  assert.equal(valueOf(calls[0], '--append-system-prompt'), path.join(skill, 'rules.md'));
  assert.deepEqual(calls[0].slice(-2), ['--', 'Do the task.']);
  const progress = fs.readFileSync(summary.progress, 'utf8');
  assert.match(progress, /bash: date$/m);
  assert.match(progress, /bash: echo a+ …$/m);
  assert.match(progress, /edit failed after 0 s/);
  assert.deepEqual(JSON.parse(fs.readFileSync(box.at('out/runs.jsonl'), 'utf8')), summary);
});

test('a refused key is an error, though pi exits 0', () => {
  const { status, summary } = setUp({ events: 'bad-key' }).run();
  assert.equal(status, 1);
  assert.equal(summary.outcome, 'error');
  assert.match(summary.cause, /^401: .*Authentication Fails/);
  assert.equal(summary.report, null);
});

test('an empty account is a quota end', () => {
  const { status, summary } = setUp({ events: 'quota' }).run();
  assert.equal(status, 5);
  assert.match(summary.cause, /Insufficient Balance/);
});

test('a last message with no text is an error', () => {
  const { status, summary } = setUp({ events: 'empty' }).run();
  assert.equal(status, 1);
  assert.match(summary.cause, /no final report/);
  assert.equal(summary.report, null);
});

test('credentials that are not ready stop the run before the start and name the untrusted checkout', () => {
  const { status, summary, calls } = setUp({ auth: 'not_ready' }).run();
  assert.equal(status, 6);
  assert.equal(summary.outcome, 'unavailable');
  assert.match(summary.cause, /not_ready.*mise trust/);
  assert.deepEqual(calls, []);
});

test('a PATH with no pi is unavailable', () => {
  const { status, summary } = setUp({}, { pi: false }).run();
  assert.equal(status, 6);
  assert.match(summary.cause, /pi did not start/);
});

test('the run waits while the Memory Gate is closed, then starts', () => {
  const { status, calls } = setUp({}, { gateClosedFor: 2 }).run('--gate-wait', '5s');
  assert.equal(status, 0);
  assert.equal(calls.length, 1);
});

test('a Memory Gate that stays closed blocks the run', () => {
  const { status, summary, calls } = setUp({}, { gateClosedFor: 99 }).run('--gate-wait', '1s');
  assert.equal(status, 75);
  assert.equal(summary.outcome, 'blocked');
  assert.match(summary.cause, /CPU slots/);
  assert.deepEqual(calls, []);
});

test('a Memory Gate whose probe fails starts nothing', () => {
  const { status, summary, calls } = setUp({}, { gateClosedFor: 'broken' }).run();
  assert.equal(status, 1);
  assert.match(summary.cause, /probe of the Memory Gate failed \(exit 1\)/);
  assert.deepEqual(calls, []);
});

test('a renamed file is in the changes under both names', () => {
  const { summary } = setUp({ run: ['git mv package.json moved.json'] }).run();
  assert.deepEqual(summary.changed, ['moved.json', 'package.json']);
});

test('an event of an unknown shape and a path in another form do not end the run', () => {
  const write = (target) => ({ type: 'tool_execution_start', toolName: 'write', args: { path: target } });
  const first = [{ type: 'message_end' }, write('file:///elsewhere/a.txt'), write('@/elsewhere/b.txt'), write(7)];
  const { status, summary } = setUp({ first: first.map((event) => `${JSON.stringify(event)}\n`).join('') }).run();
  assert.equal(status, 0);
  assert.deepEqual(summary.outside, ['/elsewhere/a.txt', '/elsewhere/b.txt', '/workspace/elsewhere/notes.md']);
  assert.match(fs.readFileSync(summary.progress, 'utf8'), /unexpected event/);
});

test('a process that holds the output of pi does not hold the runner', () => {
  const holder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-agent-')), 'pid');
  roots.push(path.dirname(holder));
  const started = Date.now();
  const { status, summary } = setUp({ holdStdout: holder }).run();
  process.kill(Number(fs.readFileSync(holder, 'utf8')));
  assert.equal(status, 0);
  assert.equal(summary.outcome, 'report');
  assert.ok(Date.now() - started < 15_000);
});

test('a process that the run left behind is in the summary with its pid', () => {
  const { summary } = setUp({ run: ['node -e "setTimeout(() => {}, 20000)" left-behind &'] }).run();
  assert.equal(summary.left.length, 1);
  assert.match(summary.left[0], /^\d+ .*left-behind$/);
  process.kill(Number.parseInt(summary.left[0], 10));
});

test('the time limit ends a run that hangs', () => {
  const { status, summary } = setUp({ events: 'cut', hang: true }).run('--time', '2s');
  assert.equal(status, 4);
  assert.equal(summary.outcome, 'timeout');
});

test('a stop from outside ends pi and still gives the summary', async () => {
  const box = setUp({ events: 'cut', hang: true });
  const child = spawn(process.execPath, [...box.args, '--prompt', 'x', '--time', '1m'], { env: box.env });
  let stdout = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    if (/bash: date/.test(chunk)) child.kill('SIGTERM');
  });
  const [status] = await once(child, 'close');
  const { summary } = box.read({ status, stdout });
  assert.equal(status, 3);
  assert.equal(summary.cause, 'stopped by SIGTERM');
  const pid = Number(/pi (\d+) starts/.exec(stdout)[1]);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('--continue opens the session of the same --out and asks for a look at the diff', () => {
  const box = setUp({});
  assert.equal(box.run('--continue').summary.cause, `--continue found no session in ${box.at('out/sessions')}`);
  const first = box.run().summary;
  const { calls, summary } = box.run('--continue');
  assert.equal(first.report, box.at('out/report-2.md'));
  assert.equal(summary.report, box.at('out/report-3.md'));
  assert.ok(fs.existsSync(first.report));
  assert.equal(calls.length, 2);
  assert.equal(valueOf(calls[1], '--session'), box.at('out/sessions/one.jsonl'));
  assert.match(calls[1].at(-1), /git diff[\s\S]*Do the task\.$/);
  assert.equal(fs.readFileSync(box.at('out/runs.jsonl'), 'utf8').trim().split('\n').length, 3);
});

test('a brief that is not there is an error before the start', () => {
  const box = setUp({});
  const child = spawnSync(process.execPath, [...box.args, '--brief', box.at('no.md'), '--time', '1m'], { encoding: 'utf8', env: box.env });
  const { status, summary, calls } = box.read(child);
  assert.equal(status, 1);
  assert.match(summary.cause, /ENOENT/);
  assert.equal(summary.brief, box.at('no.md'));
  assert.deepEqual(calls, []);
});
