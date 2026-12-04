import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({
  options: {
    cwd: { type: 'string' },
    out: { type: 'string' },
    prompt: { type: 'string' },
    resume: { type: 'string' },
    help: { type: 'boolean', default: false },
    model: { type: 'string' },
    effort: { type: 'string' },
    'add-dir': { type: 'string', multiple: true, default: [] },
    desktop: { type: 'boolean', default: false },
    fast: { type: 'boolean', default: false },
  },
});
const usage =
  'usage: codex-agent.mjs --cwd <dir> --out <dir> --prompt <text> [--resume <thread id>] [--model <m>] [--effort low|medium|high|xhigh] [--add-dir <dir>]... [--desktop] [--fast]';
if (opt.help) {
  console.log(usage);
  process.exit(0);
}
if (!opt.cwd || !opt.out || !opt.prompt) {
  console.error(usage);
  process.exit(2);
}
const cwd = path.resolve(opt.cwd);
const out = path.resolve(opt.out);
fs.mkdirSync(out, { recursive: true });
const inbox = path.join(out, 'inbox.txt');
fs.writeFileSync(inbox, '', { flag: 'a' });
const events = fs.createWriteStream(path.join(out, 'events.jsonl'), { flags: 'a' });
const progress = path.join(out, 'progress.log');
const say = (line) => {
  const entry = `${new Date().toTimeString().slice(0, 8)} ${line.replace(/\s+/g, ' ')}`;
  console.log(entry);
  fs.appendFileSync(progress, entry + '\n');
};

const server = spawn('codex', ['app-server'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
server.stderr.pipe(fs.createWriteStream(path.join(out, 'stderr.txt'), { flags: 'a' }));
server.on('exit', (code) => {
  say(`exit app-server ${code}`);
  process.exit(code ?? 1);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill());

let nextId = 0;
let buffer = '';
let threadId = null;
let turnId = null;
let lastMessage = '';
let turnCount = 0;
const pending = new Map();
const send = (message) => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const call = (method, params) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, (reply) => (reply.error ? reject(new Error(`${method}: ${JSON.stringify(reply.error)}`)) : resolve(reply.result)));
    send({ id, method, params });
  });
const text = (body) => [{ type: 'text', text: body, text_elements: [] }];

const declined = { 'item/commandExecution/requestApproval': { decision: 'decline' }, 'item/fileChange/requestApproval': { decision: 'decline' } };
function onRequest(message) {
  say(`request ${message.method} declined: approvals go to auto review`);
  const result = declined[message.method];
  if (result) send({ id: message.id, result });
  else send({ id: message.id, error: { code: -32601, message: 'The lead answers no requests; write the question in the report.' } });
}

function onNotification({ method, params = {} }) {
  const item = params.item ?? {};
  switch (method) {
    case 'turn/started':
      turnId = params.turn?.id ?? turnId;
      turnCount += 1;
      say(`turn ${turnCount} started ${turnId}`);
      break;
    case 'turn/completed': {
      turnId = null;
      fs.writeFileSync(path.join(out, 'codex-last.md'), lastMessage);
      fs.writeFileSync(path.join(out, `turn-${turnCount}.md`), lastMessage);
      const failure = params.turn?.error?.message;
      say(`turn ${turnCount} ${params.turn?.status ?? 'ended'}${failure ? ` (${failure})` : ''}: idle, waiting for inbox.txt`);
      break;
    }
    case 'item/started':
      if (item.type === 'commandExecution') say(`started: ${item.command}`);
      break;
    case 'item/completed':
      if (item.type === 'agentMessage') {
        lastMessage = item.text ?? '';
        say(`codex: ${lastMessage}`);
      } else if (item.type === 'commandExecution') say(`ran (exit ${item.exitCode}): ${item.command}`);
      else if (item.type === 'fileChange') say(`edited: ${(item.changes ?? []).map((change) => change.path).join(', ')}`);
      break;
    case 'item/autoApprovalReview/completed':
      say(`auto review ${params.review?.status} (risk ${params.review?.riskLevel}): ${params.review?.rationale ?? ''}`);
      break;
    case 'error':
      say(`${method}: ${JSON.stringify(params).slice(0, 300)}`);
      break;
  }
}

server.stdout.on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.method == null) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
      continue;
    }
    events.write(line + '\n');
    if (message.id != null) onRequest(message);
    else onNotification(message);
  }
});

await call('initialize', { clientInfo: { name: 'claude-lead', version: '1' }, capabilities: { experimentalApi: true } });
send({ method: 'initialized' });

const settings = { cwd, model: opt.model ?? null, serviceTier: opt.fast ? 'priority' : null };
if (opt.desktop) settings.sandbox = 'danger-full-access';
else {
  settings.sandbox = 'workspace-write';
  settings.approvalPolicy = 'on-request';
  settings.approvalsReviewer = 'auto_review';
}
if (opt['add-dir'].length > 0) {
  const { config } = await call('config/read', { cwd });
  const roots = config.sandbox_workspace_write?.writable_roots ?? [];
  settings.config = { 'sandbox_workspace_write.writable_roots': [...roots, ...opt['add-dir'].map((dir) => path.resolve(dir))] };
}
const thread = opt.resume ? await call('thread/resume', { threadId: opt.resume, ...settings }) : await call('thread/start', settings);
threadId = thread.thread.id;
fs.writeFileSync(path.join(out, 'thread-id'), threadId);
say(`thread ${threadId} model ${thread.model ?? ''} sandbox ${JSON.stringify(thread.sandbox ?? settings.sandbox)}`);

const start = (body) => call('turn/start', { threadId, input: text(body), effort: opt.effort ?? null });
turnId = (await start(opt.prompt)).turn.id;

let offset = fs.statSync(inbox).size;
let reading = false;
setInterval(async () => {
  const size = fs.statSync(inbox).size;
  if (reading || size <= offset) return;
  reading = true;
  const handle = fs.openSync(inbox, 'r');
  const bytes = Buffer.alloc(size - offset);
  fs.readSync(handle, bytes, 0, bytes.length, offset);
  fs.closeSync(handle);
  offset = size;
  for (const line of bytes.toString().split('\n').map((entry) => entry.trim()).filter(Boolean)) {
    try {
      if (line === '/exit') {
        say('exit requested');
        server.kill();
      } else if (line === '/interrupt') {
        if (turnId) await call('turn/interrupt', { threadId, turnId });
        say('interrupt sent');
      } else if (turnId) {
        try {
          await call('turn/steer', { threadId, expectedTurnId: turnId, input: text(line) });
          say(`steer delivered to the running turn: ${line}`);
        } catch {
          say(`turn ended before the steer; new turn from inbox: ${line}`);
          turnId = (await start(line)).turn.id;
        }
      } else {
        say(`new turn from inbox: ${line}`);
        turnId = (await start(line)).turn.id;
      }
    } catch (error) {
      say(`inbox error: ${error.message}`);
    }
  }
  reading = false;
}, 500);
