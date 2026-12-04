'use strict';
// Ad-hoc meetings (no calendar entry, recorded under a bare time stamp) are named from what was
// discussed: the subject the analysis writes into its title line ("# Meeting Analysis — <subject>",
// ":" accepted too) becomes the frontmatter title, joins the stamp in the meeting file's name and
// every details\ file, and names the task-list entry. Calendar meetings keep their calendar name;
// no subject in the output keeps the stamp, as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, PassThrough } = require('node:stream');
const { createMeetingAnalyzer, subjectFromAnalysis, titleFromSubject } = require('../app/meetingAnalyze');
const { readFrontmatter } = require('../app/meetingFrontmatter');

function fakeSpawn(behavior, counter) {
  return () => {
    counter.n++;
    const proc = new EventEmitter();
    proc.stdout = new PassThrough(); proc.stderr = new PassThrough(); proc.stdin = new PassThrough();
    proc.kill = () => {};
    proc.stdin.on('data', () => {});
    setImmediate(() => { const b = behavior(); proc.stdout.write(b.stdout || ''); proc.stdout.end(); proc.stderr.end(); proc.emit('close', b.code === undefined ? 0 : b.code); });
    return proc;
  };
}
function drained(an) { return new Promise(r => { const t = setInterval(() => { const s = an.getState(); if (!s.running && !s.queue.length) { clearInterval(t); r(); } }, 10); }); }
const walk = root => {
  const out = [];
  const rec = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) rec(p); else out.push(path.relative(root, p).split(path.sep).join('/')); } };
  if (fs.existsSync(root)) rec(root);
  return out.sort();
};

const SEGMENTS = [
  { speaker: 'T.J. Schmitz', start: 0, end: 4, text: 'can you check the plant copy in SAP' },
  { speaker: 'Speaker A', start: 4.5, end: 9, text: 'sure, copying plant 1000 to 2000 now' },
];
const TAIL = [
  '', '<!-- BEDROCK-STRUCTURED v1 -->',
  'KEY POINTS:', '- Plant copy checked', '', 'DECISIONS:', '- (none)', '', 'ACTION ITEMS:', '- (none)', '',
  'OPEN QUESTIONS:', '- (none)', '', 'COMMITMENTS:', '- (none)', '',
  'PARTICIPANTS:', '- T.J. Schmitz', '', 'SPEAKER MAP:', '- (none)', '',
  'TURNS:', '- 1: segments 0-0', '- 2: segments 1-1', '<!-- /BEDROCK-STRUCTURED -->', '',
].join('\n');
const output = (h1, summary) => h1 + '\n## Summary\n' + (summary || 'Checked the plant copy.') + '\n## Transcript\n'
  + '[T.J. Schmitz 0:00] Can you check the plant copy in SAP?\n'
  + '[Speaker A 0:04] Sure, copying plant 1000 to 2000 now.\n' + TAIL;

const STAMP = '2026-11-13-09-37-48';
const CAP_START = '2026-11-13T09:37:48-08:00';
function ym(iso) { const d = new Date(iso); return { y: String(d.getFullYear()), m: String(d.getMonth() + 1).padStart(2, '0') }; }

// opts.calendar: subject for a calendar sidecar (omitted = ad-hoc); opts.outputs: model replies
function setup(opts) {
  opts = opts || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oqx-adhoc-'));
  const transcribed = path.join(root, 'transcribed'), processed = path.join(root, 'completed');
  fs.mkdirSync(transcribed); fs.mkdirSync(processed);
  const base = opts.base || STAMP;
  fs.writeFileSync(path.join(transcribed, base + '-diarizer-response.json'), JSON.stringify({ segments: SEGMENTS }));
  fs.writeFileSync(path.join(transcribed, base + '.wav'), Buffer.alloc(2048, 7));
  fs.writeFileSync(path.join(transcribed, base + '.capture.json'), JSON.stringify({ schema: 1, started_at: CAP_START, tz: 'America/Los_Angeles', device: 'Mic' }));
  if (opts.calendar) fs.writeFileSync(path.join(transcribed, base + '.json'), JSON.stringify({ subject: opts.calendar, start: CAP_START, required_attendees: [], optional_attendees: [] }));
  const counter = { n: 0 };
  const outputs = opts.outputs || [{ stdout: output('# Meeting Analysis — SAP plant copy check') }];
  let i = 0;
  const taskDir = path.join(root, 'tasks');
  const an = createMeetingAnalyzer(Object.assign({
    resolveFolders: () => ({ unprocessed: path.join(root, 'unprocessed'), transcribed, processed }),
    resolveAi: () => 'claude',
    findClaudeExe: () => 'claude.exe', findCodexExe: () => null,
    spawn: fakeSpawn(() => outputs[Math.min(i++, outputs.length - 1)], counter),
    filingOptions: () => Object.assign({ useDetailsFolder: true, byDate: true, separateRecurring: false }, opts.filing || {}),
    resolveTaskList: () => ({ enabled: true, folder: taskDir }),
    resolveMyName: () => 'T.J. Schmitz',
  }, opts.deps || {}));
  const { y, m } = ym(CAP_START);
  return { root, transcribed, processed, base, an, counter, taskDir, home: path.join(processed, y, m), json: base + '-diarizer-response.json' };
}
const fmOf = p => readFrontmatter(fs.readFileSync(p, 'utf8')).data;

test('subjectFromAnalysis: em dash, en dash and colon separators; a bare title has no subject', () => {
  assert.equal(subjectFromAnalysis('# Meeting Analysis — SAP plant copy check\n## Summary'), 'SAP plant copy check');
  assert.equal(subjectFromAnalysis('# Meeting Analysis – Call setup\n'), 'Call setup');
  assert.equal(subjectFromAnalysis('# Meeting Analysis: Call Setup Logistics\n'), 'Call Setup Logistics');
  assert.equal(subjectFromAnalysis('#  Meeting Analysis —   Spaced out   \n'), 'Spaced out');
  assert.equal(subjectFromAnalysis('# Meeting Analysis\n## Summary\n'), '');
  assert.equal(subjectFromAnalysis('# Meeting Analysis —\n'), '');
  assert.equal(subjectFromAnalysis('## Meeting Analysis — not the title line\n'), '');
  assert.equal(subjectFromAnalysis(''), '');
});

test('titleFromSubject: file-name safe, emphasis dropped, long subjects cut at a word', () => {
  assert.equal(titleFromSubject('ChatGPT/Codex desktop app setup'), 'ChatGPTCodex desktop app setup');
  assert.equal(titleFromSubject('**Authenticator: setup?** <draft> "x" | y *'), 'Authenticator setup draft x y');
  assert.equal(titleFromSubject('  Meeting   Rescheduling.  '), 'Meeting Rescheduling');
  assert.equal(titleFromSubject('???'), '');
  const long = titleFromSubject('word '.repeat(40));
  assert.ok(long.length <= 80 && !long.endsWith(' ') && /^(word )*word$/.test(long), long);
});

test('ad-hoc meeting: named <stamp>-<subject> everywhere — file, details, title, task list', async () => {
  const s = setup();
  s.an.start(s.json, 'transcribed');
  await drained(s.an);
  assert.equal(s.an.getState().error, null);
  const named = STAMP + '-SAP plant copy check';
  const md = path.join(s.home, named + '.md');
  assert.ok(fs.existsSync(md), walk(s.processed).join(','));
  assert.equal(fs.existsSync(path.join(s.home, STAMP + '.md')), false);
  assert.deepEqual(walk(path.join(s.home, 'details')), [named + '-diarizer-response.json', named + '.capture.json', named + '.wav'].sort());
  assert.deepEqual(walk(s.transcribed), [], 'transcribed emptied');
  const fm = fmOf(md);
  assert.equal(fm.title, 'SAP plant copy check');
  assert.equal(fm.bedrock.title_source, 'analysis');
  assert.equal(fm.bedrock.filing_date, 'capture');
  const { y, m } = ym(CAP_START);
  assert.equal(s.an.getState().lastDone.md, [y, m, named + '.md'].join('/'));
  // the list is written after the queue drains
  for (let t = 0; t < 200 && !(fs.existsSync(s.taskDir) && fs.readdirSync(s.taskDir).some(f => f.endsWith('.md'))); t++) await new Promise(r => setTimeout(r, 10));
  const lists = fs.readdirSync(s.taskDir).filter(f => f.endsWith('.md'));
  assert.equal(lists.length, 1);
  const list = fs.readFileSync(path.join(s.taskDir, lists[0]), 'utf8');
  assert.match(list, /- \[ \] \*\*SAP plant copy check\*\*/);
  assert.ok(list.includes('`' + [y, m, named + '.md'].join('/') + '`'), list);
});

test('a ":" title line names the meeting too', async () => {
  const s = setup({ outputs: [{ stdout: output('# Meeting Analysis: Call Setup Logistics') }] });
  s.an.start(s.json, 'transcribed');
  await drained(s.an);
  assert.equal(s.an.getState().error, null);
  assert.equal(fmOf(path.join(s.home, STAMP + '-Call Setup Logistics.md')).title, 'Call Setup Logistics');
});

test('no subject in the output: the stamp stays the name and the title, as before', async () => {
  const s = setup({ outputs: [{ stdout: output('# Meeting Analysis') }] });
  s.an.start(s.json, 'transcribed');
  await drained(s.an);
  assert.equal(s.an.getState().error, null);
  const md = path.join(s.home, STAMP + '.md');
  assert.ok(fs.existsSync(md), walk(s.processed).join(','));
  assert.equal(fmOf(md).title, STAMP);
  assert.equal(fmOf(md).bedrock.title_source, undefined);
  assert.ok(fs.existsSync(path.join(s.home, 'details', STAMP + '.wav')));
});

test('a calendar meeting keeps its calendar name and title whatever the analysis says', async () => {
  const base = STAMP + '-Weekly Ops';
  const s = setup({ base, calendar: 'Weekly Ops' });
  s.an.start(s.json, 'transcribed');
  await drained(s.an);
  assert.equal(s.an.getState().error, null);
  const md = path.join(s.home, base + '.md');
  assert.ok(fs.existsSync(md), walk(s.processed).join(','));
  assert.equal(fmOf(md).title, 'Weekly Ops');
  assert.equal(fmOf(md).bedrock.title_source, undefined);
});

test('a name the user gave (not a bare stamp) is never replaced', async () => {
  const base = STAMP + '-test 2';
  const s = setup({ base });
  s.an.start(s.json, 'transcribed');
  await drained(s.an);
  assert.equal(s.an.getState().error, null);
  assert.ok(fs.existsSync(path.join(s.home, base + '.md')), walk(s.processed).join(','));
});

test('cleanup failure after a renamed publish: the retry clears the leftovers, no second model call — with or without the journal', async () => {
  for (const loseJournal of [false, true]) {
    let block = true;
    const fsx = Object.assign({}, fs, { promises: Object.assign({}, fs.promises, {
      rm: async (p, o) => { if (block && /\.wav$/i.test(p)) throw new Error('EBUSY'); return fs.promises.rm(p, o); },
    }) });
    const s = setup({ deps: { fs: fsx } });
    s.an.start(s.json, 'transcribed');
    await drained(s.an);
    assert.match(s.an.getState().lastDone.warning, /committed, with leftovers in transcribed/);
    if (loseJournal) fs.rmSync(path.join(s.transcribed, STAMP + '.completed.json'));
    block = false;
    s.an.start(s.json, 'transcribed');
    await drained(s.an);
    assert.equal(s.an.getState().error, null, 'loseJournal=' + loseJournal);
    assert.match(s.an.getState().lastDone.warning, /already completed; leftovers cleared/);
    assert.deepEqual(walk(s.transcribed), []);
    assert.equal(s.counter.n, 1, 'no second model call (loseJournal=' + loseJournal + ')');
    assert.deepEqual(fs.readdirSync(s.home).filter(n => n.endsWith('.md')), [STAMP + '-SAP plant copy check.md']);
  }
});

test('re-analysis in completed: a named meeting keeps its file names; a title line without a subject keeps the title', async () => {
  const s = setup({ outputs: [{ stdout: output('# Meeting Analysis — SAP plant copy check') }, { stdout: output('# Meeting Analysis', 'Second pass.') }] });
  s.an.start(s.json, 'transcribed');
  await drained(s.an);
  const named = STAMP + '-SAP plant copy check';
  const { y, m } = ym(CAP_START);
  s.an.start([y, m, 'details', named + '-diarizer-response.json'].join('/'), 'processed');
  await drained(s.an);
  assert.equal(s.an.getState().error, null);
  const md = path.join(s.home, named + '.md');
  assert.match(fs.readFileSync(md, 'utf8'), /Second pass\./);
  const fm = fmOf(md);
  assert.equal(fm.title, 'SAP plant copy check');
  assert.equal(fm.bedrock.title_source, 'analysis');
  assert.equal(fm.bedrock.revision, 2);
});

test('Classic note style: <stamp>-<subject>-analysis.md, its record and sources under the same name', async () => {
  const s = setup({ filing: { noteStyle: 'classic', useDetailsFolder: true } });
  s.an.start(s.json, 'transcribed');
  await drained(s.an);
  assert.equal(s.an.getState().error, null);
  const named = STAMP + '-SAP plant copy check';
  assert.ok(fs.existsSync(path.join(s.home, named + '-analysis.md')), walk(s.processed).join(','));
  assert.deepEqual(walk(path.join(s.home, 'details')), [named + '-diarizer-response.json', named + '.bedrock.json', named + '.capture.json', named + '.wav'].sort());
  const rec = require('../app/meetingRecord').readRecord(fs, path.join(s.home, named + '-analysis.md'));
  assert.equal(rec.ok, true);
  assert.equal(rec.data.title, 'SAP plant copy check');
});
