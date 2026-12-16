import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const EXIT = { report: 0, error: 1, usage: 2, stopped: 3, timeout: 4, quota: 5, unavailable: 6, blocked: 75 };
const GATE_CLOSED = 75;
const GATE_POLL_MS = 60_000;
const KILL_GRACE_MS = 10_000;
const DRAIN_MS = 2_000;
const CHECK_LIMIT_MS = 120_000;
const RUN_MARK = `PI_AGENT_RUN=${randomUUID()}`;
const SLOW_TOOL_MS = 30_000;

const usage =
  'usage: pi-agent.mjs --cwd <dir> --out <dir> (--prompt <text> | --brief <file>) --time <40m|90s|2h> [--continue] [--model <provider/id>] [--thinking <level>] [--gate-wait <1h>]';
const opt = readArgs();
function readArgs() {
  try {
    return parseArgs({
      options: {
        cwd: { type: 'string' },
        out: { type: 'string' },
        prompt: { type: 'string' },
        brief: { type: 'string' },
        time: { type: 'string' },
        continue: { type: 'boolean', default: false },
        model: { type: 'string', default: 'deepseek/deepseek-flash' },
        thinking: { type: 'string', default: 'high' },
        'gate-wait': { type: 'string', default: '1h' },
        help: { type: 'boolean', default: false },
      },
    }).values;
  } catch (error) {
    console.error(`${error.message}\n${usage}`);
    process.exit(EXIT.usage);
  }
}
if (opt.help) {
  console.log(usage);
  process.exit(0);
}
const limitMs = parseDuration(opt.time);
const gateWaitMs = parseDuration(opt['gate-wait']);
if (!opt.cwd || !opt.out || !limitMs || !gateWaitMs || Boolean(opt.prompt) === Boolean(opt.brief)) {
  console.error(usage);
  process.exit(EXIT.usage);
}

const cwd = path.resolve(opt.cwd);
const out = path.resolve(opt.out);
const sessions = path.join(out, 'sessions');
const progressPath = path.join(out, 'progress.log');
const stderrPath = path.join(out, 'pi-stderr.txt');
const runsPath = path.join(out, 'runs.jsonl');

function parseDuration(text) {
  const match = /^(\d+)([smh])$/.exec(text ?? '');
  return match ? Number(match[1]) * { s: 1_000, m: 60_000, h: 3_600_000 }[match[2]] : 0;
}

function say(line) {
  const flat = line.replace(/\s+/g, ' ');
  const entry = `${new Date().toTimeString().slice(0, 8)} ${flat.length > 240 ? `${flat.slice(0, 240)} …` : flat}`;
  console.log(entry);
  fs.appendFileSync(progressPath, `${entry}\n`);
}

function git(...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
  return result.status === 0 ? result.stdout : null;
}

function worktreeState() {
  const status = git('status', '--porcelain=v1', '-z', '--untracked-files=all');
  if (status === null) return null;
  const entries = status.split('\0');
  const files = new Map();
  for (let at = 0; at < entries.length; at += 1) {
    const entry = entries[at];
    if (!entry) continue;
    const file = entry.slice(3);
    const moved = entry[0] === 'R' || entry[0] === 'C';
    if (moved) at += 1;
    for (const name of moved ? [file, entries[at]] : [file]) files.set(name, fingerprint(path.join(cwd, name)));
  }
  return { head: git('rev-parse', '--verify', '-q', 'HEAD')?.trim(), files };
}

function fingerprint(full) {
  try {
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (!stat) return 'deleted';
    return stat.isFile() ? createHash('sha1').update(fs.readFileSync(full)).digest('hex') : 'not a file';
  } catch (error) {
    return error.code;
  }
}

function outsideOf(target) {
  const plain = target.replace(/^@/, '');
  const named = plain.startsWith('file://') ? fileURLToPath(plain) : plain.replace(/^~(?=\/|$)/, os.homedir());
  const full = path.resolve(cwd, named);
  return [cwd, out].some((root) => full === root || full.startsWith(root + path.sep)) ? null : full;
}

function processesLeft() {
  const options = { encoding: 'utf8', maxBuffer: 1 << 28, timeout: CHECK_LIMIT_MS };
  const withEnvironment = process.platform === 'darwin' ? ['-axEww', '-o', 'pid=,command='] : ['axeww', '-o', 'pid=,command='];
  const marked = (spawnSync('ps', withEnvironment, options).stdout ?? '').split('\n').filter((row) => row.includes(RUN_MARK));
  if (marked.length === 0) return [];
  const pids = marked.map((row) => row.trim().split(' ')[0]).join(',');
  const rows = (spawnSync('ps', ['-ww', '-o', 'pid=,command=', '-p', pids], options).stdout ?? '').trim().split('\n');
  return rows.filter(Boolean).map((row) => row.trim().slice(0, 200));
}

function newestSession() {
  const files = fs.existsSync(sessions) ? fs.readdirSync(sessions).filter((name) => name.endsWith('.jsonl')) : [];
  const newest = files
    .map((name) => path.join(sessions, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)
    .at(-1);
  return newest ?? null;
}

const summary = {
  started: new Date().toISOString(),
  brief: opt.brief ? path.resolve(opt.brief) : null,
  outcome: 'error',
  cause: null,
  report: null,
  session: null,
  changed: null,
  commits: [],
  outside: [],
  left: [],
  model: opt.model,
  thinking: opt.thinking,
  turns: 0,
  minutes: 0,
  contextTokens: 0,
  costUsd: 0,
  progress: progressPath,
};
const end = (outcome, cause = null) => Object.assign(summary, { outcome, cause });

let child = null;
let stopSignal = null;
let wake = null;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopSignal ??= signal;
    stopChild();
    wake?.();
  });
}
function stopChild() {
  if (!child) return;
  const target = child;
  target.kill('SIGTERM');
  setTimeout(() => target.exitCode === null && target.signalCode === null && target.kill('SIGKILL'), KILL_GRACE_MS).unref();
}
const pause = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });

function credentialsProblem() {
  const check = spawnSync('pi', ['auth', 'check', '--model', opt.model, '--json'], { cwd, encoding: 'utf8', timeout: CHECK_LIMIT_MS });
  if (check.error) return `pi did not start: ${check.error.message}`;
  if (check.status === 0) return null;
  const reply = `${check.stdout}${check.stderr}`.trim();
  const trust = spawnSync('mise', ['trust', '--show'], { cwd, encoding: 'utf8', timeout: CHECK_LIMIT_MS }).stdout ?? '';
  const untrusted = /: untrusted$/m.test(trust)
    ? ` mise does not trust the config of this checkout, so the command that reads the key fails: read its mise.toml, run "mise trust ${cwd}", and start again.`
    : '';
  return `no credentials for ${opt.model}: ${reply}.${untrusted}`;
}

function gateScript() {
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir')?.trim();
  if (!common) return null;
  const script = path.join(path.dirname(path.dirname(common)), 'zotlit-repo/packages/scripts/scripts/memory-gate.ts');
  return fs.existsSync(script) ? script : null;
}

async function gateProblem() {
  const script = gateScript();
  if (!script) {
    say('no ZotLit Repo beside this checkout, so no Memory Gate: start without it');
    return null;
  }
  const deadline = Date.now() + gateWaitMs;
  for (let told = false; ; told = true) {
    const probe = spawnSync(process.execPath, [script, '--probe'], { encoding: 'utf8', timeout: CHECK_LIMIT_MS });
    if (probe.status === 0) return null;
    if (probe.status !== GATE_CLOSED) throw new Error(`the probe of the Memory Gate failed (exit ${probe.status}): node ${script} --probe`);
    const verdict = probe.stdout.split('\n')[0] || 'Memory Gate: closed';
    if (!told) say(`wait: ${verdict}`);
    const left = deadline - Date.now();
    if (left <= 0) return verdict;
    await pause(Math.min(GATE_POLL_MS, gateWaitMs / 10, left));
    if (stopSignal) return null;
  }
}

const textOf = (message) =>
  message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim();

function runPi(prompt, session) {
  const args = ['-p', '--mode', 'json', '--model', opt.model, '--thinking', opt.thinking, '--no-mcp', '--approve'];
  args.push('--session-dir', sessions, '--name', path.basename(out));
  args.push('--append-system-prompt', path.join(import.meta.dirname, 'rules.md'));
  if (session) args.push('--session', session);
  args.push('--', prompt);
  const stderr = fs.openSync(stderrPath, 'w');
  const [markName, markValue] = RUN_MARK.split('=');
  child = spawn('pi', args, { cwd, stdio: ['ignore', 'pipe', stderr], env: { ...process.env, [markName]: markValue } });
  say(`pi ${child.pid} starts in ${cwd}`);
  const run = { last: null, timedOut: false, exit: null, spawnError: null };
  const watchdog = setTimeout(() => {
    run.timedOut = true;
    stopChild();
  }, limitMs);
  const outside = new Set();
  const onEvent = (event) => {
    if (event.type === 'tool_execution_start') {
      const { command, path: target } = event.args ?? {};
      say(`${event.toolName}: ${command ?? target ?? JSON.stringify(event.args ?? {})}`);
      const stray = ['write', 'edit'].includes(event.toolName) && target && outsideOf(target);
      if (stray) outside.add(stray);
    } else if (event.type === 'tool_execution_end' && (event.isError || event.durationMs > SLOW_TOOL_MS)) {
      say(`${event.toolName} ${event.isError ? 'failed' : 'ended'} after ${Math.round((event.durationMs ?? 0) / 1000)} s`);
    } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const { usage: used, errorMessage } = event.message;
      run.last = event.message;
      summary.turns += 1;
      summary.contextTokens = Math.max(summary.contextTokens, used?.totalTokens ?? 0);
      summary.costUsd += used?.cost?.total ?? 0;
      if (errorMessage) say(`model error: ${errorMessage}`);
    } else if (/retry|compaction/.test(event.type)) say(event.type);
  };
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      try {
        onEvent(JSON.parse(line));
      } catch (error) {
        if (!(error instanceof SyntaxError)) say(`unexpected event: ${error.message}`);
      }
    }
  });
  return new Promise((resolve) => {
    child.on('error', (error) => {
      run.spawnError = error;
    });
    child.on('exit', (code, signal) => {
      run.exit = signal ?? code;
      setTimeout(() => child?.stdout.destroy(), DRAIN_MS).unref();
    });
    child.on('close', () => {
      clearTimeout(watchdog);
      child = null;
      fs.closeSync(stderr);
      summary.outside = [...outside].sort();
      resolve(run);
    });
  });
}

function settle({ last, timedOut, exit, spawnError }) {
  if (spawnError) return end('unavailable', `pi did not start: ${spawnError.message}`);
  const text = last ? textOf(last) : '';
  if (text) {
    const round = fs.existsSync(runsPath) ? fs.readFileSync(runsPath, 'utf8').split('\n').length : 1;
    summary.report = path.join(out, `report-${round}.md`);
    fs.writeFileSync(summary.report, `${text}\n`);
  }
  if (stopSignal) return end('stopped', `stopped by ${stopSignal}`);
  if (timedOut) return end('timeout', `the time limit of ${opt.time} ended the run`);
  if (last?.errorMessage) {
    const quota = /^(402|429)\b|insufficient balance|rate limit/i.test(last.errorMessage);
    return end(quota ? 'quota' : 'error', last.errorMessage);
  }
  if (last?.stopReason === 'stop' && text) return end('report');
  const stderr = fs.readFileSync(stderrPath, 'utf8').trim().split('\n')[0];
  if (last) return end('error', `pi ended with no final report (stop reason ${last.stopReason}, exit ${exit})`);
  return end('error', stderr || `pi ended with no message (exit ${exit})`);
}

async function main() {
  if (!fs.statSync(cwd).isDirectory()) throw new Error(`--cwd ${cwd} is not a directory`);
  if (opt.brief) fs.accessSync(path.resolve(opt.brief), fs.constants.R_OK);
  const session = opt.continue ? newestSession() : null;
  if (opt.continue && !session) throw new Error(`--continue found no session in ${sessions}`);
  const problem = credentialsProblem();
  if (problem) return end('unavailable', problem);
  const closed = await gateProblem();
  if (stopSignal) return end('stopped', `stopped by ${stopSignal} before the start`);
  if (closed) return end('blocked', closed);

  const task = opt.prompt ?? `Read ${path.resolve(opt.brief)} in full and carry it out exactly.`;
  const resumed =
    'Your earlier round in this session has ended. The worktree can differ from what you remember: read "git status" and "git diff" first. Uncommitted changes there are yours.';
  const before = worktreeState();
  const started = Date.now();
  const run = await runPi(session ? `${resumed}\n${task}` : task, session);
  summary.minutes = Math.round((Date.now() - started) / 6_000) / 10;
  summary.costUsd = Math.round(summary.costUsd * 10_000) / 10_000;
  summary.session = newestSession();
  summary.left = processesLeft();
  settle(run);
  const after = before && worktreeState();
  if (!after) return undefined;
  const names = new Set([...before.files.keys(), ...after.files.keys()]);
  summary.changed = [...names].filter((file) => before.files.get(file) !== after.files.get(file)).sort();
  if (after.head !== before.head) {
    const range = before.head ? `${before.head}..HEAD` : 'HEAD';
    summary.commits = git('log', '--first-parent', '--format=%h %s', range)?.trim().split('\n').filter(Boolean) ?? [];
  }
  return undefined;
}

fs.mkdirSync(out, { recursive: true });
try {
  await main();
} catch (error) {
  end('error', error.message);
}
const line = JSON.stringify(summary);
fs.appendFileSync(runsPath, `${line}\n`);
console.log(line);
process.exit(EXIT[summary.outcome]);
