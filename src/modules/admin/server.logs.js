// The server logs of the three processes (pm2: whatsapp-api, whatsapp-worker, whatsapp-sessions), for the
// admin dashboard (admin.routes.js /system/logs): the files pm2 writes in ~/.pm2/logs, today's and the days
// pm2-logrotate kept (whatsapp-sessions-out__2026-12-08_00-00-00.log …, about 7 days).
//
// Only these files can be read: the name must match FILE_NAME (no folder, no "..") and the file must really be
// in the logs folder (not a link to elsewhere). What is shown has its secrets hidden (utils/redact.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { redactText } = require('../../utils/redact');

// PM2_LOG_DIR when pm2 writes elsewhere; otherwise <PM2_HOME or ~/.pm2>/logs
const logDir = () => process.env.PM2_LOG_DIR || path.join(process.env.PM2_HOME || path.join(os.homedir(), '.pm2'), 'logs');
const FILE_NAME = /^whatsapp-(api|worker|sessions)-(out|error)(?:-\d+)?(?:__(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2}))?\.log$/;
const PROCESSES = ['api', 'worker', 'sessions'];
const MAX_LINES = 5000;
const TAIL_BYTES = 4 * 1024 * 1024; // the end of the file read for the latest lines
const MAX_SCAN_BYTES = 512 * 1024 * 1024; // a search reads the whole file, up to this size
const ANSI = /\x1b\[[0-9;]*m/g;
// pino's levels
const LEVEL_NAMES = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' };
const LEVEL_VALUES = { debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };

const notFound = () => ({ status: 404, message: 'Log file not found' });

/** The absolute path of a log file, or throws 404: unknown names, and files outside the folder, are refused */
function resolveFile(name) {
  if (typeof name !== 'string' || !FILE_NAME.test(name)) throw notFound();
  const dir = logDir();
  const file = path.join(dir, name);
  let real;
  let realDir;
  try {
    real = fs.realpathSync(file);
    realDir = fs.realpathSync(dir);
  } catch {
    throw notFound();
  }
  if (path.dirname(real) !== realDir) throw notFound();
  return real;
}

/** The log files there are: process, stream (out/error), the day a rotated file was closed (null: the current file), size */
function listFiles() {
  const dir = logDir();
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { dir, files: [] };
  }
  const files = [];
  for (const name of names) {
    const m = FILE_NAME.exec(name);
    if (!m) continue;
    let stat;
    try {
      stat = fs.statSync(path.join(dir, name));
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    files.push({
      name,
      process: m[1],
      stream: m[2],
      rotatedAt: m[3] ? `${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null,
      size: stat.size,
      modifiedAt: stat.mtime
    });
  }
  // By process and stream, the current file first, then the newest days
  files.sort((a, b) => PROCESSES.indexOf(a.process) - PROCESSES.indexOf(b.process)
    || a.stream.localeCompare(b.stream)
    || (a.rotatedAt === null ? -1 : b.rotatedAt === null ? 1 : b.rotatedAt.localeCompare(a.rotatedAt)));
  return { dir, files };
}

/** One line, readable: pino's JSON lines give their time, level and message; other lines stay as they are */
function parseLine(raw) {
  const text = redactText(raw.replace(ANSI, ''));
  if (text.startsWith('{')) {
    try {
      const j = JSON.parse(text);
      if (j && typeof j === 'object' && (j.msg !== undefined || j.level !== undefined)) {
        const { level, time, msg, pid, hostname, ...rest } = j;
        const extra = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : '';
        return {
          time: time ? new Date(time).toISOString() : null,
          level: LEVEL_NAMES[level] || (typeof level === 'string' ? level : null),
          levelValue: typeof level === 'number' ? level : LEVEL_VALUES[level] || null,
          text: `${msg ?? ''}${extra}`.slice(0, 8000)
        };
      }
    } catch { /* not JSON after all */ }
  }
  return { time: null, level: null, levelValue: null, text: text.slice(0, 8000) };
}

// Lines without a level (a stack trace, console.error) are kept whatever the level asked
const keepLevel = (line, minLevel) => !minLevel || line.levelValue === null || line.levelValue >= minLevel;

/**
 * The last `lines` lines of a log file (default 500, at most 5000), newest last. With q: the last lines that
 * contain it (any case), reading the whole file. level: warn | error … keeps that level and above.
 */
async function readFile(name, { lines = 500, q = '', level = '' } = {}) {
  const file = resolveFile(name);
  const stat = fs.statSync(file);
  const want = Math.min(MAX_LINES, Math.max(1, Number(lines) || 500));
  const search = typeof q === 'string' ? q.trim().slice(0, 200).toLowerCase() : '';
  const minLevel = LEVEL_VALUES[level] || null;
  const meta = { name, size: stat.size, modifiedAt: stat.mtime };

  if (!search && !minLevel) {
    // The end of the file only: a big log is not read whole for its last lines
    const start = Math.max(0, stat.size - TAIL_BYTES);
    const length = stat.size - start;
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buffer, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    let all = buffer.toString('utf8').split('\n');
    if (start > 0) all = all.slice(1); // the first line was cut
    if (all.length && all[all.length - 1] === '') all.pop();
    const shown = all.slice(-want);
    return { ...meta, lines: shown.map(parseLine), matched: null, partial: start > 0 && all.length < want };
  }

  // A search (or a level): every line of the file, the last `want` matches kept
  const kept = [];
  let matched = 0;
  const stream = fs.createReadStream(file, { encoding: 'utf8', start: Math.max(0, stat.size - MAX_SCAN_BYTES) });
  const reader = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const raw of reader) {
    if (search && !raw.toLowerCase().includes(search)) continue;
    const line = parseLine(raw);
    if (!keepLevel(line, minLevel)) continue;
    matched++;
    kept.push(line);
    if (kept.length > want) kept.shift();
  }
  return { ...meta, lines: kept, matched, partial: stat.size > MAX_SCAN_BYTES };
}

/** The whole file, its secrets hidden, line by line into `res` (a download) */
async function streamFile(name, res) {
  const file = resolveFile(name);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  const reader = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const raw of reader) {
    if (!res.write(`${redactText(raw.replace(ANSI, ''))}\n`)) await new Promise(resolve => res.once('drain', resolve));
  }
  res.end();
}

module.exports = { listFiles, readFile, streamFile, resolveFile, parseLine, FILE_NAME, logDir };
