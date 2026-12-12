import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const EXIT = { report: 0, error: 1, usage: 2, denied: 3, timeout: 4, quota: 5, unavailable: 6 };
const RETRIES = 2;
const MIN_ATTEMPT_SECONDS = 60;

const usage =
  'usage: agy-agent.mjs --cwd <dir> --out <dir> (--prompt <text> | --brief <file>) --model <id> --time <40m|90s|1h> [--conversation <id>] [--add-dir <dir>]... [--sandbox]';
const opt = readArgs();
function readArgs() {
  try {
    return parseArgs({
      options: {
    cwd: { type: 'string' },
    out: { type: 'string' },
    prompt: { type: 'string' },
    brief: { type: 'string' },
    model: { type: 'string' },
    time: { type: 'string' },
    conversation: { type: 'string' },
    'add-dir': { type: 'string', multiple: true, default: [] },
    sandbox: { type: 'boolean', default: false },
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
const limitSeconds = parseDuration(opt.time);
if (!opt.cwd || !opt.out || !opt.model || !limitSeconds || Boolean(opt.prompt) === Boolean(opt.brief)) {
  console.error(usage);
  process.exit(EXIT.usage);
}

const cwd = path.resolve(opt.cwd);
const out = path.resolve(opt.out);
const eventsPath = path.join(out, 'events.jsonl');
const logPath = path.join(out, 'agy-log.txt');
const reportPath = path.join(out, 'report.md');
const deadline = Date.now() + limitSeconds * 1000;
const say = (line) => console.log(`${new Date().toTimeString().slice(0, 8)} ${line}`);

function parseDuration(text) {
  const match = /^(\d+)([smh])$/.exec(text ?? '');
  return match ? Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2]] : 0;
}

function trackedChanges() {
  const status = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=no'], { cwd, encoding: 'utf8' });
  if (status.status !== 0) return null;
  const entries = status.stdout.split('\0');
  const files = new Map();
  for (let at = 0; at < entries.length; at += 1) {
    const entry = entries[at];
    if (!entry) continue;
    const file = entry.slice(3);
    if (entry[0] === 'R' || entry[0] === 'C') at += 1;
    files.set(file, fingerprint(path.join(cwd, file)));
  }
  return files;
}

function fingerprint(full) {
  try {
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (!stat) return 'deleted';
    return stat.isFile() ? createHash('sha1').update(fs.readFileSync(full)).digest('hex') : `modified ${stat.mtimeMs}`;
  } catch (error) {
    return error.code;
  }
}

function deniedStep(steps) {
  const step = [...steps.values()].filter((entry) => entry.step_type === 'tool' && entry.state !== 'DONE').at(-1);
  if (!step) return { tool: 'unknown', path: null };
  const parameters = step.tool_info?.parameters ?? {};
  const key = Object.keys(parameters).find((name) => /path|file|dir/i.test(name));
  return { tool: step.tool_name, path: key ? String(parameters[key]) : JSON.stringify(parameters) };
}

function runAttempt(prompt, conversation) {
  const seconds = Math.floor((deadline - Date.now()) / 1000);
  const args = ['-p', prompt, '--model', opt.model, '--settings', path.join(import.meta.dirname, 'guard.json')];
  args.push('--output-format', 'stream-json', '--print-timeout', `${seconds}s`);
  if (conversation) args.push('--conversation', conversation);
  for (const dir of opt['add-dir']) args.push('--add-dir', path.resolve(dir));
  if (opt.sandbox) args.push('--sandbox');
  const events = fs.openSync(eventsPath, 'a');
  const log = fs.openSync(logPath, 'a');
  const child = spawn('agy', args, { cwd, stdio: ['ignore', 'pipe', log] });
  current = child;
  let timedOut = false;
  const watchdog = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
  }, (seconds + 30) * 1000);
  const steps = new Map();
  let result = null;
  let id = conversation;
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    fs.writeSync(events, chunk);
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      id = event.conversation_id ?? event.step_update?.conversation_id ?? event.result?.conversation_id ?? id;
      if (event.step_update) steps.set(event.step_update.step_index, event.step_update);
      if (event.result) result = event.result;
    }
  });
  return new Promise((resolve) => {
    let spawnError = null;
    child.on('error', (error) => {
      spawnError = error;
    });
    child.on('close', (code) => {
      clearTimeout(watchdog);
      current = null;
      fs.closeSync(events);
      fs.closeSync(log);
      resolve({ code, result, steps, conversation: id, timedOut, spawnError });
    });
  });
}

function classify({ result, timedOut, spawnError }, logStart) {
  if (spawnError) return 'unavailable';
  const log = fs.readFileSync(logPath, 'utf8').slice(logStart);
  if (result?.status === 'SUCCESS' && result.response?.trim()) return 'report';
  if (/RESOURCE_EXHAUSTED|\b429\b/.test(log + JSON.stringify(result?.error ?? ''))) return 'quota';
  if (timedOut || result?.finished_reason === 'print_timeout') return 'timeout';
  if (result?.denied_actions?.length && !result.response?.trim()) return 'denied';
  return 'error';
}

let current = null;
let stopped = null;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopped = signal;
    current?.kill('SIGTERM');
  });
}

let conversation = opt.conversation;
const denied = [];
let attempts = 0;
let outcome = 'error';
let cause = null;
let response = '';
let before = null;
try {
  await run();
} catch (error) {
  outcome = 'error';
  cause = error.message;
}

async function run() {
  if (!fs.statSync(cwd).isDirectory()) throw new Error(`--cwd ${cwd} is not a directory`);
  if (opt.brief) fs.accessSync(path.resolve(opt.brief), fs.constants.R_OK);
  fs.mkdirSync(out, { recursive: true });
  before = trackedChanges();
  let prompt = opt.prompt ?? `Read ${path.resolve(opt.brief)} and carry it out exactly.`;
  for (;;) {
    if (stopped) {
      cause = `stopped by ${stopped}`;
      outcome = 'error';
      return;
    }
    attempts += 1;
    say(`attempt ${attempts}${conversation ? ` continues ${conversation}` : ''}`);
    const logStart = fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
    const attempt = await runAttempt(prompt, conversation);
    conversation = attempt.conversation;
    response = attempt.result?.response ?? '';
    outcome = classify(attempt, logStart);
    say(`attempt ${attempts}: ${outcome} (agy exit ${attempt.code})`);
    if (attempt.spawnError) cause = `agy did not start: ${attempt.spawnError.message}`;
    else if (stopped) cause = `stopped by ${stopped}`;
    else if (outcome === 'error' && !attempt.result) cause = `agy ended with no result (exit ${attempt.code})`;
    if (stopped && outcome !== 'report') outcome = 'error';
    if (outcome !== 'denied' || stopped) break;
    const step = deniedStep(attempt.steps);
    denied.push(step);
    if (attempts > RETRIES || deadline - Date.now() < MIN_ATTEMPT_SECONDS * 1000 || !conversation) break;
    prompt = [
      `The run stopped at ${step.tool} of ${step.path}: a headless run cannot approve that action, so it was denied.`,
      'Do not repeat it, by this tool or another one. Go on with the task without it,',
      'and end with your report, which names the step you could not take.',
    ].join(' ');
  }
  if (response.trim()) fs.writeFileSync(reportPath, response);
}

const after = before && trackedChanges();
const changed =
  before && after
    ? [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file)).sort()
    : null;
console.log(
  JSON.stringify({
    outcome,
    cause,
    report: response.trim() ? reportPath : null,
    conversation: conversation ?? null,
    denied,
    attempts,
    changed,
    log: fs.existsSync(logPath) ? logPath : null,
  }),
);
process.exit(EXIT[outcome]);
