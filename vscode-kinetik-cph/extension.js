const vscode = require('vscode');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');

const LISTEN_PORT = 27122;

let currentProblem = null;
let testResults = [];
let submitStatusBanner = '';
let viewProvider = null;
let server = null;
let signalTimer = null;
let activeSubmitPoll = null;
let lastLoadedSignalKey = '';
let nextLocalSubId = 1;
const localPendingSubmits = [];
const localSubmitStatuses = new Map();

function getConfig() {
  return vscode.workspace.getConfiguration('kinetikCph');
}

function getCompanionUrl() {
  const raw = String(getConfig().get('companionUrl') || 'http://127.0.0.1:3001').trim();
  return raw.replace(/\/+$/, '');
}

function getSolutionsBaseDir() {
  const configured = String(getConfig().get('solutionsDir') || '').trim();
  if (configured) {
    return configured.startsWith('~') ? path.join(os.homedir(), configured.slice(1)) : configured;
  }
  const folders = vscode.workspace.workspaceFolders || [];
  for (const f of folders) {
    const candidate = path.join(f.uri.fsPath, 'solutions');
    if (fs.existsSync(candidate)) return candidate;
  }
  if (folders.length > 0) {
    return path.join(folders[0].uri.fsPath, 'solutions');
  }
  return path.join(os.homedir(), 'KinetikCP-Solutions');
}

function getSignalFilePath() {
  return path.join(getSolutionsBaseDir(), '.kinetik-latest.json');
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Reusable real interactive VS Code bash terminal
let kTerminal = null;

function ensureTerminal(cwd, showPanel = true) {
  if (!kTerminal || kTerminal.exitStatus !== undefined) {
    kTerminal = vscode.window.createTerminal({
      name: 'Kinetik CPH',
      cwd: cwd || undefined,
    });
  }
  if (showPanel) {
    kTerminal.show(true);
  }
  return kTerminal;
}

function runInteractiveInTerminal() {
  if (!currentProblem) {
    vscode.window.showWarningMessage('Kinetik CPH: No active problem.');
    return;
  }
  const activeFile =
    currentProblem.solutionFile && fs.existsSync(currentProblem.solutionFile)
      ? currentProblem.solutionFile
      : vscode.window.activeTextEditor?.document.fileName;

  if (!activeFile || !fs.existsSync(activeFile)) {
    vscode.window.showErrorMessage('Kinetik CPH: Solution file not found.');
    return;
  }

  for (const doc of vscode.workspace.textDocuments) {
    if (doc.fileName === activeFile && doc.isDirty) {
      doc.save();
    }
  }

  const dir = path.dirname(activeFile);
  const base = path.basename(activeFile);
  const ext = path.extname(activeFile).toLowerCase();
  const term = ensureTerminal(dir, true);

  // Cancel any prior waiting stdin program cleanly before running
  term.sendText('\x03', false);
  let cmd = '';
  if (ext === '.cpp' || ext === '.cc') {
    cmd = `cd "${dir}" && g++ -O2 -std=c++17 "${base}" -o .kinetik_sol.out && ./.kinetik_sol.out`;
  } else if (ext === '.py') {
    cmd = `cd "${dir}" && python3 "${base}"`;
  } else if (ext === '.js') {
    cmd = `cd "${dir}" && node "${base}"`;
  } else {
    vscode.window.showErrorMessage(`Unsupported extension: ${ext}`);
    return;
  }
  term.sendText(cmd, true);
}

function logTerm(text = '') {
  // Stream structured test report into a real bash terminal via printf or OutputChannel if needed
  // Wait: to keep the bash terminal clean and interactive, we write a tiny report file and cat it
  // only when runAllTests completes (implemented in runAllTests).
  void text;
}

function normalizeOut(s) {
  return String(s || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .trim();
}

function defaultJudgeMode(raw) {
  if (raw?.judgeMode) return raw.judgeMode;
  const name = raw?.problemName || raw?.problem_name || '';
  if (/palindrome\s*reorder/i.test(name)) return 'multi';
  return 'exact';
}

function isPalindromeStr(s) {
  for (let l = 0, r = s.length - 1; l < r; l++, r--) {
    if (s[l] !== s[r]) return false;
  }
  return true;
}

function sameCharMultiset(a, b) {
  if (a.length !== b.length) return false;
  return a.split('').sort().join('') === b.split('').sort().join('');
}

function evaluateTestOutput(problem, test, actualRaw) {
  const mode = problem?.judgeMode || 'exact';
  const normExp = normalizeOut(test?.output || '');
  const normAct = normalizeOut(actualRaw || '');
  if (normAct === normExp) return { status: 'AC', note: '' };

  if (mode === 'float') {
    const expTokens = normExp.split(/\s+/).filter(Boolean);
    const actTokens = normAct.split(/\s+/).filter(Boolean);
    if (expTokens.length !== actTokens.length) return { status: 'WA', note: '' };
    for (let i = 0; i < expTokens.length; i++) {
      const eNum = Number(expTokens[i]);
      const aNum = Number(actTokens[i]);
      if (Number.isFinite(eNum) && Number.isFinite(aNum)) {
        const tol = 1e-6 * Math.max(1, Math.abs(eNum));
        if (Math.abs(aNum - eNum) > tol) return { status: 'WA', note: '' };
      } else if (expTokens[i] !== actTokens[i]) {
        return { status: 'WA', note: '' };
      }
    }
    return { status: 'AC', note: 'Float tolerance ≤ 1e-6' };
  }

  if (mode === 'unordered_lines') {
    const expLines = normExp.split('\n').map((l) => l.trim()).filter(Boolean).sort();
    const actLines = normAct.split('\n').map((l) => l.trim()).filter(Boolean).sort();
    const ok = expLines.length === actLines.length && expLines.every((v, idx) => v === actLines[idx]);
    return { status: ok ? 'AC' : 'WA', note: ok ? 'Unordered lines match' : '' };
  }

  if (mode === 'unordered_tokens') {
    const expToks = normExp.split(/\s+/).filter(Boolean).sort();
    const actToks = normAct.split(/\s+/).filter(Boolean).sort();
    const ok = expToks.length === actToks.length && expToks.every((v, idx) => v === actToks[idx]);
    return { status: ok ? 'AC' : 'WA', note: ok ? 'Unordered tokens match' : '' };
  }

  if (mode === 'multi') {
    if (!normAct && normExp) return { status: 'WA', note: 'Empty output' };
    const negs = new Set(['NO SOLUTION', 'IMPOSSIBLE', '-1', 'NO']);
    const expUpper = normExp.toUpperCase();
    const actUpper = normAct.toUpperCase();
    if (negs.has(expUpper) || negs.has(actUpper)) {
      return { status: expUpper === actUpper ? 'AC' : 'WA', note: '' };
    }
    if (/palindrome/i.test(problem?.problemName || '') && normExp.length >= 2 && isPalindromeStr(normExp)) {
      const valid = isPalindromeStr(normAct) && sameCharMultiset(normExp, normAct);
      return {
        status: valid ? 'AC' : 'WA',
        note: valid ? 'Valid palindrome permutation' : 'Not a valid palindrome permutation',
      };
    }
    return { status: 'MULTI', note: 'Multi-answer problem — verify output validity' };
  }

  return { status: 'WA', note: '' };
}

function persistProblemMeta(problem) {
  if (!problem?.solutionFile) return;
  const metaPath = path.join(path.dirname(problem.solutionFile), '.kinetik-problem.json');
  try {
    const existing = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          ...existing,
          platform: problem.platform,
          problemId: problem.problemId,
          problemName: problem.problemName,
          url: problem.url,
          folderType: problem.folderType,
          timeLimit: problem.timeLimit,
          memoryLimit: problem.memoryLimit,
          judgeMode: problem.judgeMode || 'exact',
          tests: problem.tests || [],
          repoPath: problem.repoPath,
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // ignore metadata write errors
  }
}

function normalizeTests(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function getSubmitUrl(problem) {
  if (!problem || !problem.url) return '';
  const u = problem.url;
  if (problem.platform === 'Codeforces') {
    const m1 = u.match(/contest\/(\d+)\/problem\/([A-Za-z0-9]+)/i);
    if (m1) return `https://codeforces.com/contest/${m1[1]}/submit?submittedProblemIndex=${m1[2]}`;
    const m2 = u.match(/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)/i);
    if (m2) return `https://codeforces.com/problemset/submit/${m2[1]}/${m2[2]}`;
  }
  if (problem.platform === 'CSES') {
    const m = u.match(/task\/(\d+)/i);
    if (m) return `https://cses.fi/problemset/submit/${m[1]}/`;
  }
  if (problem.platform === 'AtCoder') {
    const m = u.match(/(https:\/\/atcoder\.jp\/contests\/[^/]+)/i);
    if (m) return `${m[1]}/submit?taskScreenName=${problem.problemId || ''}`;
  }
  return u;
}

function isWorkspaceCpRepo() {
  const folders = vscode.workspace.workspaceFolders || [];
  return folders.some((f) => fs.existsSync(path.join(f.uri.fsPath, 'solutions', '.kinetik-latest.json')));
}

function safeSlug(str, fallback = 'problem') {
  const clean = String(str || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || fallback;
}

function resolveAuthorName() {
  const fromSetting = String(getConfig().get('authorName') || '').trim();
  if (fromSetting) return fromSetting;
  try {
    const gitName = execFileSync('git', ['config', 'user.name'], { timeout: 1000, encoding: 'utf8' }).trim();
    if (gitName) return gitName;
  } catch {}
  try {
    return os.userInfo().username || 'Coder';
  } catch {
    return 'Coder';
  }
}

function materializeStandaloneProblem(rawProblem) {
  const baseDir = getSolutionsBaseDir();
  const platform = rawProblem.platform || 'Codeforces';
  const folderType =
    rawProblem.folderType || rawProblem.folder_type || (platform === 'LeetCode' ? 'dsa' : 'cp');
  const lang = String(rawProblem.language || getConfig().get('defaultLanguage') || 'cpp').replace(/^\./, '');
  const problemId = rawProblem.problemId || rawProblem.problem_id || '';
  const problemName = rawProblem.problemName || rawProblem.problem_name || 'Problem';
  const platformDir = safeSlug(platform, 'Misc');
  const namePart = safeSlug(problemName, 'Problem');
  const idPart = safeSlug(problemId, '');
  const stem = idPart ? `${idPart}_${namePart}` : namePart;

  const repoDir = `${folderType}/${platformDir}/${stem}`;
  const repoPath = `${repoDir}/${stem}.${lang}`;
  const targetDir = path.join(baseDir, folderType, platformDir, stem);
  fs.mkdirSync(targetDir, { recursive: true });

  const solutionFile = path.join(targetDir, `${stem}.${lang}`);
  if (!fs.existsSync(solutionFile)) {
    const starter =
      lang === 'cpp'
        ? `#include <bits/stdc++.h>\nusing namespace std;\n\n#define MOD 1000000007\n#define endl '\\n'\n#define int long long\n\nint32_t main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n\n    \n\n    return 0;\n}\n`
        : lang === 'py'
          ? `import sys\ninput = sys.stdin.readline\n\ndef solve():\n    pass\n\nif __name__ == '__main__':\n    solve()\n`
          : `// ${problemName}\n`;
    const header = [
      `// Author: ${resolveAuthorName()}`,
      `// Problem: ${problemId ? problemId + ' - ' : ''}${problemName}`,
      `// Platform: ${platform}`,
      `// URL: ${rawProblem.url || ''}`,
      `// Date: ${new Date().toLocaleString()}`,
      '',
      '',
    ].join('\n');
    fs.writeFileSync(solutionFile, header + starter, 'utf8');
  }

  const tests = normalizeTests(rawProblem.tests ?? rawProblem.tests_json);
  const judgeMode = defaultJudgeMode(rawProblem);
  const meta = {
    platform,
    problemId,
    problemName,
    url: rawProblem.url || '',
    folderType,
    timeLimit: rawProblem.timeLimit || rawProblem.time_limit || 2000,
    memoryLimit: rawProblem.memoryLimit || rawProblem.memory_limit || 256,
    judgeMode,
    tests,
    repoPath,
    solutionFile,
    updatedAt: Date.now(),
  };

  fs.writeFileSync(path.join(targetDir, '.kinetik-problem.json'), JSON.stringify(meta, null, 2), 'utf8');
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(getSignalFilePath(), JSON.stringify(meta, null, 2), 'utf8');
  } catch {}
  return meta;
}

async function openProblemInEditor(rawProblem, shouldOpenDoc = true) {
  const tests = normalizeTests(rawProblem.tests ?? rawProblem.tests_json);
  const problem = {
    id: rawProblem.id,
    platform: rawProblem.platform,
    problemId: rawProblem.problemId || rawProblem.problem_id || '',
    problemName: rawProblem.problemName || rawProblem.problem_name || 'Problem',
    url: rawProblem.url || '',
    folderType: rawProblem.folderType || rawProblem.folder_type || 'cp',
    timeLimit: rawProblem.timeLimit || rawProblem.time_limit || 2000,
    memoryLimit: rawProblem.memoryLimit || rawProblem.memory_limit || 256,
    judgeMode: defaultJudgeMode(rawProblem),
    tests,
    solutionFile: rawProblem.solutionFile || rawProblem.solution_file || '',
    repoPath: rawProblem.repoPath || '',
  };

  currentProblem = problem;
  submitStatusBanner = '';
  testResults = tests.map(() => ({ status: 'PENDING', actual: '', timeMs: 0 }));

  if (shouldOpenDoc && problem.solutionFile && fs.existsSync(problem.solutionFile)) {
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(problem.solutionFile));
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch {
      // ignore
    }
  }
  if (viewProvider) viewProvider.refresh();
  if (shouldOpenDoc) vscode.commands.executeCommand('kinetikCph.judgeView.focus');
}

function loadFromActiveEditorMeta(editor) {
  const filePath = editor?.document?.fileName;
  if (!filePath) return false;
  const metaPath = path.join(path.dirname(filePath), '.kinetik-problem.json');
  if (!fs.existsSync(metaPath)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const tests = normalizeTests(meta.tests);
    currentProblem = {
      platform: meta.platform,
      problemId: meta.problemId || '',
      problemName: meta.problemName || 'Problem',
      url: meta.url || '',
      folderType: meta.folderType || 'cp',
      timeLimit: meta.timeLimit || 2000,
      memoryLimit: meta.memoryLimit || 256,
      judgeMode: defaultJudgeMode(meta),
      tests,
      solutionFile: filePath,
      repoPath: meta.repoPath || '',
    };
    submitStatusBanner = '';
    testResults = tests.map(() => ({ status: 'PENDING', actual: '', timeMs: 0 }));
    if (viewProvider) viewProvider.refresh();
    return true;
  } catch {
    return false;
  }
}

function checkSignalFile() {
  try {
    const signalFile = getSignalFilePath();
    if (!fs.existsSync(signalFile)) return;
    const raw = fs.readFileSync(signalFile, 'utf8');
    const data = JSON.parse(raw);
    const key = `${data.id || ''}:${data.updatedAt || ''}:${data.solutionFile || ''}`;
    if (!key || key === lastLoadedSignalKey) return;

    const firstBoot = lastLoadedSignalKey === '';
    lastLoadedSignalKey = key;
    if (firstBoot && currentProblem) return;

    const shouldOpen = !firstBoot && (vscode.window.state.focused || isWorkspaceCpRepo());
    openProblemInEditor(data, shouldOpen);
  } catch {
    // ignore transient read error
  }
}

function runCommandWithInput(cmd, args, cwd, stdinData, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(cmd, args, { cwd });
    let stdout = '';
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGKILL');
        resolve({ tle: true, code: -1, stdout, stderr, timeMs: Date.now() - start });
      }
    }, timeoutMs);

    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ tle: false, code: -1, stdout, stderr: err.message, timeMs: Date.now() - start });
      }
    });
    child.on('close', (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ tle: false, code, stdout, stderr, timeMs: Date.now() - start });
      }
    });

    if (stdinData) child.stdin.write(stdinData);
    child.stdin.end();
  });
}

async function runAllTests() {
  if (!currentProblem) {
    vscode.window.showWarningMessage('Kinetik CPH: No problem loaded.');
    return;
  }

  const activeFile =
    currentProblem.solutionFile && fs.existsSync(currentProblem.solutionFile)
      ? currentProblem.solutionFile
      : vscode.window.activeTextEditor?.document.fileName;

  if (!activeFile || !fs.existsSync(activeFile)) {
    vscode.window.showErrorMessage('Kinetik CPH: Solution file not found.');
    return;
  }

  for (const doc of vscode.workspace.textDocuments) {
    if (doc.fileName === activeFile && doc.isDirty) {
      await doc.save();
    }
  }

  const reportLines = [
    `Kinetik CPH — ${currentProblem.problemId ? currentProblem.problemId + ' ' : ''}${currentProblem.problemName}`,
    `File: ${activeFile}`,
    '------------------------------------------------------------',
  ];

  const ext = path.extname(activeFile).toLowerCase();
  const dir = path.dirname(activeFile);
  let runnerCmd = '';
  let runnerArgs = [];

  const printReportInTerminal = () => {
    const reportPath = path.join(dir, '.kinetik_report.txt');
    fs.writeFileSync(reportPath, reportLines.join('\n') + '\n', 'utf8');
    const term = ensureTerminal(dir, true);
    term.sendText('\x03', false);
    term.sendText(`cd "${dir}" && cat .kinetik_report.txt`, true);
  };

  if (ext === '.cpp' || ext === '.cc') {
    const binPath = path.join(dir, '.kinetik_sol.out');
    reportLines.push(`$ g++ -O2 -std=c++17 ${path.basename(activeFile)} -o .kinetik_sol.out`);
    const compileOk = await new Promise((resolve) => {
      execFile('g++', ['-O2', '-std=c++17', activeFile, '-o', binPath], (err, stdout, stderr) => {
        if (err) {
          const msg = stderr || err.message;
          reportLines.push(`[COMPILE ERROR]\n${msg}`);
          printReportInTerminal();
          testResults = (currentProblem.tests || []).map(() => ({
            status: 'CE',
            actual: msg,
            timeMs: 0,
          }));
          if (viewProvider) viewProvider.refresh();
          resolve(false);
        } else {
          reportLines.push('Compiled successfully.');
          resolve(true);
        }
      });
    });
    if (!compileOk) return;
    runnerCmd = binPath;
  } else if (ext === '.py') {
    runnerCmd = 'python3';
    runnerArgs = [activeFile];
  } else if (ext === '.js') {
    runnerCmd = 'node';
    runnerArgs = [activeFile];
  } else {
    vscode.window.showErrorMessage(`Unsupported extension: ${ext}`);
    return;
  }

  const tests = currentProblem.tests || [];
  const nextResults = [];

  for (let i = 0; i < tests.length; i++) {
    const t = tests[i];
    const res = await runCommandWithInput(runnerCmd, runnerArgs, dir, t.input || '', currentProblem.timeLimit || 3000);
    reportLines.push('');
    if (res.tle) {
      reportLines.push(`--- Test #${i + 1} [TLE] (${res.timeMs}ms) ---`);
      reportLines.push(`Input:\n${t.input || '(empty)'}`);
      reportLines.push(`Expected:\n${t.output || '(empty)'}`);
      nextResults.push({ status: 'TLE', actual: res.stdout, timeMs: res.timeMs });
    } else if (res.code !== 0) {
      const errOut = res.stderr || res.stdout;
      reportLines.push(`--- Test #${i + 1} [RE] (${res.timeMs}ms) ---`);
      reportLines.push(`Input:\n${t.input || '(empty)'}`);
      reportLines.push(`Error:\n${errOut}`);
      nextResults.push({ status: 'RE', actual: errOut, timeMs: res.timeMs });
    } else {
      const verdictInfo = evaluateTestOutput(currentProblem, t, res.stdout);
      const tag = verdictInfo.status === 'MULTI' ? 'MULTI-ANS' : verdictInfo.status;
      reportLines.push(`--- Test #${i + 1} [${tag}] (${res.timeMs}ms)${verdictInfo.note ? ' — ' + verdictInfo.note : ''} ---`);
      reportLines.push(`Input:\n${t.input || '(empty)'}`);
      reportLines.push(`Expected:\n${t.output || '(empty)'}`);
      reportLines.push(`Output:\n${res.stdout.trimEnd() || '(empty)'}`);
      nextResults.push({
        status: verdictInfo.status,
        note: verdictInfo.note,
        actual: res.stdout.trimEnd(),
        timeMs: res.timeMs,
      });
    }
  }

  printReportInTerminal();
  testResults = nextResults;
  if (viewProvider) viewProvider.refresh();
}

async function submitSolutionOnly() {
  if (!currentProblem) {
    vscode.window.showWarningMessage('Kinetik CPH: No active problem.');
    return;
  }

  const activeFile =
    currentProblem.solutionFile && fs.existsSync(currentProblem.solutionFile)
      ? currentProblem.solutionFile
      : vscode.window.activeTextEditor?.document.fileName;

  if (!activeFile || !fs.existsSync(activeFile)) {
    vscode.window.showErrorMessage('Kinetik CPH: Solution file not found.');
    return;
  }

  for (const doc of vscode.workspace.textDocuments) {
    if (doc.fileName === activeFile && doc.isDirty) {
      await doc.save();
    }
  }

  const code = fs.readFileSync(activeFile, 'utf8');
  const ext = path.extname(activeFile).replace('.', '') || 'cpp';

  const submitUrl = getSubmitUrl(currentProblem);
  if (!submitUrl || submitUrl.startsWith('file://')) {
    submitStatusBanner = 'Local HTML problem — click "Push to GitHub" when ready.';
    if (viewProvider) viewProvider.refresh();
    return;
  }

  submitStatusBanner = 'Opening Chrome submit page & submitting...';
  if (viewProvider) viewProvider.refresh();
  logTerm(`\nSubmitting ${currentProblem.problemId || currentProblem.problemName} to ${currentProblem.platform}...`);

  const companionUrl = getCompanionUrl();
  const payload = {
    platform: currentProblem.platform,
    problemId: currentProblem.problemId || '',
    problemName: currentProblem.problemName,
    url: currentProblem.url,
    submitUrl,
    code,
    language: ext,
  };

  let useStandalone = false;
  let subId = null;

  try {
    const pendRes = await fetchWithTimeout(
      `${companionUrl}/api/companion/pending-submit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      1200
    );
    if (!pendRes.ok) throw new Error(`HTTP ${pendRes.status}`);
    const pendJson = await pendRes.json();
    subId = pendJson.id;
  } catch {
    useStandalone = true;
    subId = nextLocalSubId++;
    localPendingSubmits.push({
      id: subId,
      platform: payload.platform,
      problem_id: payload.problemId,
      problem_name: payload.problemName,
      url: payload.url,
      submit_url: payload.submitUrl,
      code: payload.code,
      language: payload.language,
      consumed: 0,
    });
    localSubmitStatuses.set(subId, {
      id: subId,
      platform: payload.platform,
      problem_id: payload.problemId,
      verdict: 'Queued for Chrome submit...',
      detail: 'Standalone',
      done: false,
    });
  }

  const started = Date.now();
  if (activeSubmitPoll) clearInterval(activeSubmitPoll);
  activeSubmitPoll = setInterval(async () => {
    try {
      let sJson = null;
      if (useStandalone) {
        sJson = localSubmitStatuses.get(subId) || { verdict: 'Waiting...', detail: '', done: false };
      } else {
        const sRes = await fetchWithTimeout(`${companionUrl}/api/companion/submit-status/${subId}`, {}, 3000);
        sJson = await sRes.json();
      }
      const timedOut = !sJson.done && Date.now() - started > 90000;

      if (timedOut) {
        clearInterval(activeSubmitPoll);
        activeSubmitPoll = null;
        submitStatusBanner = 'Timed out waiting for judge — check your Chrome tab.';
        if (viewProvider) viewProvider.refresh();
        return;
      }

      submitStatusBanner = `${sJson.verdict}${sJson.detail ? ' — ' + sJson.detail : ''}`;
      if (viewProvider) viewProvider.refresh();

      if (sJson.done) {
        clearInterval(activeSubmitPoll);
        activeSubmitPoll = null;
        const finalMsg = `${currentProblem.problemId || currentProblem.problemName}: ${sJson.verdict}`;
        logTerm(`Judge Verdict: ${finalMsg}`);
        if (/accepted|^ok$/i.test(sJson.verdict)) {
          vscode.window.showInformationMessage(`${finalMsg} — click "Push to GitHub" to save it to your repo!`);
        } else {
          vscode.window.showWarningMessage(finalMsg);
        }
      }
    } catch {
      clearInterval(activeSubmitPoll);
      activeSubmitPoll = null;
    }
  }, 1500);
}

async function resolveStandaloneGhToken() {
  const explicit = String(getConfig().get('githubToken') || '').trim();
  if (explicit) return explicit;
  try {
    return execFileSync('gh', ['auth', 'token'], { timeout: 2500, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

async function pushStandaloneToGitHub({ platform, problemId, problemName, folderType, language, code, verdict, repoPath }) {
  const repo = String(getConfig().get('githubRepo') || '').trim();
  const branch = String(getConfig().get('githubBranch') || 'main').trim() || 'main';
  if (!repo || !repo.includes('/')) {
    const choice = await vscode.window.showWarningMessage(
      'Set "Kinetik CPH: Github Repo" (owner/repo) in VS Code Settings to push directly without the companion server.',
      'Open Settings'
    );
    if (choice === 'Open Settings') {
      vscode.commands.executeCommand('workbench.action.openSettings', 'kinetikCph.github');
    }
    throw new Error('GitHub repo not configured in VS Code Settings (kinetikCph.githubRepo)');
  }

  const token = await resolveStandaloneGhToken();
  if (!token) {
    throw new Error('GitHub auth missing — set kinetikCph.githubToken or run "gh auth login"');
  }

  const safeFolder = folderType || (platform === 'LeetCode' ? 'dsa' : 'cp');
  const platDir = safeSlug(platform, 'Misc');
  const stem = safeSlug(problemId, '') ? `${safeSlug(problemId)}_${safeSlug(problemName)}` : safeSlug(problemName);
  const targetRepoPath = repoPath || `${safeFolder}/${platDir}/${stem}/${stem}.${language}`;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${targetRepoPath.split('/').map(encodeURIComponent).join('/')}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'Kinetik-CPH-VSCode',
  };

  let existingSha;
  const checkRes = await fetchWithTimeout(`${apiUrl}?ref=${encodeURIComponent(branch)}`, { headers }, 8000);
  if (checkRes.ok) {
    const checkJson = await checkRes.json();
    existingSha = checkJson.sha;
  }

  const putRes = await fetchWithTimeout(
    apiUrl,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        message: `feat(${platDir.toLowerCase()}): ${problemId ? problemId + ' - ' : ''}${problemName} [${verdict}]`,
        content: Buffer.from(code, 'utf8').toString('base64'),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    },
    12000
  );

  const putJson = await putRes.json();
  if (!putRes.ok) {
    throw new Error(putJson?.message || `GitHub HTTP ${putRes.status}`);
  }
  return { status: 'pushed', repoPath: targetRepoPath };
}

async function pushSolutionToGitHubOnly() {
  if (!currentProblem) {
    vscode.window.showWarningMessage('Kinetik CPH: No active problem.');
    return;
  }

  const activeFile =
    currentProblem.solutionFile && fs.existsSync(currentProblem.solutionFile)
      ? currentProblem.solutionFile
      : vscode.window.activeTextEditor?.document.fileName;

  if (!activeFile || !fs.existsSync(activeFile)) {
    vscode.window.showErrorMessage('Kinetik CPH: Solution file not found.');
    return;
  }

  for (const doc of vscode.workspace.textDocuments) {
    if (doc.fileName === activeFile && doc.isDirty) {
      await doc.save();
    }
  }

  const code = fs.readFileSync(activeFile, 'utf8');
  const ext = path.extname(activeFile).replace('.', '') || 'cpp';
  const allPassed = testResults.length > 0 && testResults.every((r) => r.status === 'AC');
  const verdict =
    submitStatusBanner && /accepted/i.test(submitStatusBanner)
      ? 'Accepted'
      : allPassed
        ? 'AC (Local Verified)'
        : 'Solved';

  submitStatusBanner = 'Pushing to GitHub...';
  if (viewProvider) viewProvider.refresh();

  const companionUrl = getCompanionUrl();
  const payload = {
    platform: currentProblem.platform,
    problemId: currentProblem.problemId || '',
    problemName: currentProblem.problemName,
    url: currentProblem.url,
    folderType: currentProblem.folderType,
    language: ext,
    code,
    verdict,
    repoPath: currentProblem.repoPath || '',
  };

  try {
    let pushJson = null;
    try {
      const pushRes = await fetchWithTimeout(
        `${companionUrl}/api/github/push`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        3500
      );
      pushJson = await pushRes.json();
      if (!pushRes.ok) throw new Error(pushJson.error || `HTTP ${pushRes.status}`);
    } catch (err) {
      // Fall back to direct GitHub REST API only if the local companion server is unreachable
      if (/abort|fetch failed|ECONNREFUSED|ENOTFOUND/i.test(err.message || '')) {
        pushJson = await pushStandaloneToGitHub(payload);
      } else {
        throw err;
      }
    }

    const ghMsg =
      pushJson.status === 'pushed'
        ? `Pushed to GitHub: ${pushJson.repoPath}`
        : `Saved locally: ${pushJson.repoPath} (${pushJson.message || 'Check GitHub settings'})`;
    submitStatusBanner = ghMsg;
    logTerm(ghMsg);
    if (viewProvider) viewProvider.refresh();
    vscode.window.showInformationMessage(ghMsg);
  } catch (err) {
    submitStatusBanner = `GitHub Push Error: ${err.message}`;
    if (viewProvider) viewProvider.refresh();
    vscode.window.showErrorMessage(`GitHub Push Error: ${err.message}`);
  }
}

async function pullLatestFromServer() {
  const companionUrl = getCompanionUrl();
  try {
    const res = await fetchWithTimeout(`${companionUrl}/api/companion/latest`, {}, 1200);
    const latest = await res.json();
    if (!latest) {
      vscode.window.showInformationMessage('Kinetik CPH: No scanned problems yet.');
      return;
    }
    await openProblemInEditor(latest, true);
  } catch {
    const sig = getSignalFilePath();
    if (fs.existsSync(sig)) {
      try {
        const latest = JSON.parse(fs.readFileSync(sig, 'utf8'));
        await openProblemInEditor(latest, true);
        return;
      } catch {}
    }
    vscode.window.showInformationMessage('Kinetik CPH: Scan a problem from Chrome to load it here.');
  }
}

class JudgeViewProvider {
  constructor() {
    this._view = null;
  }

  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    if (!currentProblem) {
      if (!loadFromActiveEditorMeta(vscode.window.activeTextEditor)) {
        pullLatestFromServer().catch(() => {});
      }
    }
    webviewView.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === 'run') await runAllTests();
      if (msg.type === 'runInteractive') runInteractiveInTerminal();
      if (msg.type === 'submit') await submitSolutionOnly();
      if (msg.type === 'pushGithub') await pushSolutionToGitHubOnly();
      if (msg.type === 'pull') await pullLatestFromServer();
      if (msg.type === 'showTerm') {
        const dir = currentProblem?.solutionFile ? path.dirname(currentProblem.solutionFile) : undefined;
        ensureTerminal(dir, true);
      }
      if (msg.type === 'openFile' && currentProblem?.solutionFile) {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(currentProblem.solutionFile));
        await vscode.window.showTextDocument(doc, { preview: false });
      }
      if (msg.type === 'addTest' && currentProblem) {
        currentProblem.tests = currentProblem.tests || [];
        currentProblem.tests.push({ input: '', output: '' });
        testResults.push({ status: 'PENDING', actual: '', timeMs: 0 });
        this.refresh();
      }
      if (msg.type === 'updateTest' && currentProblem) {
        const t = currentProblem.tests[msg.index];
        if (t) t[msg.field] = msg.value;
      }
      if (msg.type === 'deleteTest' && currentProblem) {
        currentProblem.tests.splice(msg.index, 1);
        testResults.splice(msg.index, 1);
        persistProblemMeta(currentProblem);
        this.refresh();
      }
      if (msg.type === 'setJudgeMode' && currentProblem) {
        currentProblem.judgeMode = msg.mode || 'exact';
        persistProblemMeta(currentProblem);
        testResults = (currentProblem.tests || []).map((t, i) => {
          const prev = testResults[i];
          if (!prev || prev.status === 'PENDING' || prev.status === 'CE' || prev.status === 'TLE' || prev.status === 'RE') {
            return prev || { status: 'PENDING', actual: '', timeMs: 0 };
          }
          const ev = evaluateTestOutput(currentProblem, t, prev.actual);
          return { ...prev, status: ev.status, note: ev.note };
        });
        this.refresh();
      }
    });
    this.refresh();
  }

  refresh() {
    if (!this._view) return;
    this._view.webview.html = this._renderHtml();
  }

  _escape(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  _rowsFor(str, minRows = 3, maxRows = 12) {
    const lines = String(str || '').split('\n').length;
    return Math.max(minRows, Math.min(maxRows, lines + 1));
  }

  _renderHtml() {
    const baseStyle = `
      <style>
        * { box-sizing: border-box; }
        body {
          margin: 0;
          padding: 12px;
          color: var(--vscode-foreground);
          background: var(--vscode-sideBar-background);
          font-family: var(--vscode-font-family, system-ui, sans-serif);
          font-size: 12px;
        }
        .header {
          padding-bottom: 10px;
          margin-bottom: 10px;
          border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
        }
        .meta {
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 11px;
          color: var(--vscode-descriptionForeground);
          margin-bottom: 4px;
        }
        .title {
          font-size: 13px;
          font-weight: 600;
          line-height: 1.35;
          color: var(--vscode-foreground);
        }
        .actions {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 6px;
          margin-bottom: 10px;
        }
        .btn {
          flex: 1;
          padding: 7px 10px;
          border-radius: 4px;
          border: 1px solid transparent;
          font-size: 12px;
          font-weight: 500;
          cursor: pointer;
          text-align: center;
        }
        .btn-primary {
          background: var(--vscode-button-background);
          color: var(--vscode-button-foreground);
        }
        .btn-primary:hover { background: var(--vscode-button-hoverBackground); }
        .btn-secondary {
          background: var(--vscode-button-secondaryBackground);
          color: var(--vscode-button-secondaryForeground);
        }
        .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
        .btn-ghost {
          background: transparent;
          color: var(--vscode-textLink-foreground);
          border: none;
          padding: 2px 6px;
          font-size: 11px;
          cursor: pointer;
        }
        .btn-ghost:hover { text-decoration: underline; }
        .status-banner {
          background: var(--vscode-editor-background);
          border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
          border-radius: 4px;
          padding: 7px 9px;
          margin-bottom: 10px;
          font-size: 11.5px;
          line-height: 1.4;
        }
        .section-bar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 8px;
          font-size: 11px;
          color: var(--vscode-descriptionForeground);
        }
        .card {
          background: var(--vscode-editor-background);
          border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
          border-radius: 6px;
          padding: 10px;
          margin-bottom: 10px;
        }
        .card-top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 8px;
        }
        .badge {
          font-size: 10.5px;
          font-weight: 600;
          padding: 2px 7px;
          border-radius: 4px;
          border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
        }
        .badge-ac { color: #73c991; background: rgba(115, 201, 145, 0.1); border-color: rgba(115, 201, 145, 0.3); }
        .badge-wa { color: #f17c7c; background: rgba(241, 124, 124, 0.1); border-color: rgba(241, 124, 124, 0.3); }
        .badge-multi { color: #7dd3fc; background: rgba(125, 211, 252, 0.1); border-color: rgba(125, 211, 252, 0.3); }
        .badge-pending { color: var(--vscode-descriptionForeground); background: transparent; }
        .mode-select {
          background: var(--vscode-dropdown-background, var(--vscode-input-background));
          color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
          border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, rgba(128,128,128,0.25)));
          border-radius: 4px;
          padding: 2px 6px;
          font-size: 11px;
          cursor: pointer;
        }
        label {
          display: block;
          font-size: 10.5px;
          color: var(--vscode-descriptionForeground);
          margin: 6px 0 3px;
        }
        textarea, pre {
          width: 100%;
          background: var(--vscode-input-background);
          color: var(--vscode-input-foreground);
          border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.25));
          border-radius: 4px;
          padding: 7px 9px;
          font-family: var(--vscode-editor-font-family, ui-monospace, monospace);
          font-size: 12px;
          line-height: 1.48;
          white-space: pre;
          overflow-x: auto;
          margin: 0;
        }
        textarea { resize: vertical; }
        textarea:focus {
          outline: 1px solid var(--vscode-focusBorder);
          border-color: var(--vscode-focusBorder);
        }
      </style>
    `;

    if (!currentProblem) {
      return `<!doctype html>
      <html><head>${baseStyle}</head>
        <body>
          <div class="header"><div class="title">Kinetik CPH</div></div>
          <p style="color:var(--vscode-descriptionForeground);line-height:1.5;margin-bottom:12px;">
            Scan any problem from Chrome or click below to load the latest scanned problem.
          </p>
          <button class="btn btn-primary" style="width:100%;" onclick="vscode.postMessage({type:'pull'})">
            Load Latest Problem
          </button>
          <script>const vscode = acquireVsCodeApi();</script>
        </body>
      </html>`;
    }

    const tests = currentProblem.tests || [];
    const testsHtml = tests
      .map((t, i) => {
        const res = testResults[i] || { status: 'PENDING', actual: '', timeMs: 0 };
        const badgeCls =
          res.status === 'AC'
            ? 'badge badge-ac'
            : res.status === 'MULTI'
              ? 'badge badge-multi'
              : res.status === 'PENDING'
                ? 'badge badge-pending'
                : 'badge badge-wa';
        const statusLabel =
          res.status === 'PENDING'
            ? 'Pending'
            : `${res.status === 'MULTI' ? 'MULTI-ANS' : res.status}${res.timeMs ? ` · ${res.timeMs}ms` : ''}`;
        return `
          <div class="card">
            <div class="card-top">
              <span style="font-weight:600;font-size:11.5px;">Test Case ${i + 1}</span>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="${badgeCls}" title="${this._escape(res.note || '')}">${statusLabel}</span>
                <button class="btn-ghost" title="Delete test case" onclick="vscode.postMessage({type:'deleteTest',index:${i}})">✕</button>
              </div>
            </div>
            ${res.note ? `<div style="font-size:10.5px;color:var(--vscode-descriptionForeground);margin-bottom:4px;">${this._escape(res.note)}</div>` : ''}
            <label>Input</label>
            <textarea rows="${this._rowsFor(t.input, 3, 12)}" oninput="vscode.postMessage({type:'updateTest',index:${i},field:'input',value:this.value})">${this._escape(t.input)}</textarea>
            <label>Expected Output</label>
            <textarea rows="${this._rowsFor(t.output, 2, 10)}" oninput="vscode.postMessage({type:'updateTest',index:${i},field:'output',value:this.value})">${this._escape(t.output)}</textarea>
            ${
              res.actual
                ? `<label>Actual Output</label><pre>${this._escape(res.actual)}</pre>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    return `<!doctype html>
    <html><head>${baseStyle}</head>
      <body>
        <div class="header">
          <div class="meta">
            <span>${this._escape(currentProblem.platform)} · ${this._escape(currentProblem.folderType)}/</span>
            <div>
              <button class="btn-ghost" onclick="vscode.postMessage({type:'showTerm'})">Terminal</button>
              <button class="btn-ghost" onclick="vscode.postMessage({type:'pull'})">↻ Sync</button>
            </div>
          </div>
          <div class="title">
            ${this._escape(currentProblem.problemId ? currentProblem.problemId + ' · ' : '')}${this._escape(currentProblem.problemName)}
          </div>
          ${
            currentProblem.solutionFile
              ? `<button class="btn-ghost" style="padding-left:0;margin-top:4px;" onclick="vscode.postMessage({type:'openFile'})">Open ${this._escape(path.basename(currentProblem.solutionFile))}</button>`
              : ''
          }
        </div>

        <div class="actions">
          <button class="btn btn-primary" onclick="vscode.postMessage({type:'run'})">Run Tests</button>
          <button class="btn btn-secondary" onclick="vscode.postMessage({type:'runInteractive'})">Run Interactive</button>
          <button class="btn btn-secondary" onclick="vscode.postMessage({type:'submit'})">Submit</button>
          <button class="btn btn-secondary" onclick="vscode.postMessage({type:'pushGithub'})">Push GitHub</button>
        </div>

        ${
          submitStatusBanner
            ? `<div class="status-banner" style="border-color:${
                /accepted/i.test(submitStatusBanner)
                  ? 'rgba(115, 201, 145, 0.45)'
                  : /wrong|error|tle|exceeded|failed/i.test(submitStatusBanner)
                    ? 'rgba(241, 124, 124, 0.45)'
                    : 'var(--vscode-panel-border)'
              };color:${
                /accepted/i.test(submitStatusBanner)
                  ? '#73c991'
                  : /wrong|error|tle|exceeded|failed/i.test(submitStatusBanner)
                    ? '#f17c7c'
                    : 'var(--vscode-foreground)'
              };">${this._escape(submitStatusBanner)}</div>`
            : ''
        }

        <div class="section-bar">
          <span>Test Cases (${tests.length})</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <select class="mode-select" title="Judge comparison mode" onchange="vscode.postMessage({type:'setJudgeMode',mode:this.value})">
              <option value="exact" ${(currentProblem.judgeMode || 'exact') === 'exact' ? 'selected' : ''}>Exact</option>
              <option value="multi" ${currentProblem.judgeMode === 'multi' ? 'selected' : ''}>Multi-Answer</option>
              <option value="unordered_lines" ${currentProblem.judgeMode === 'unordered_lines' ? 'selected' : ''}>Any Line Order</option>
              <option value="unordered_tokens" ${currentProblem.judgeMode === 'unordered_tokens' ? 'selected' : ''}>Any Token Order</option>
              <option value="float" ${currentProblem.judgeMode === 'float' ? 'selected' : ''}>Float (1e-6)</option>
            </select>
            <button class="btn-ghost" onclick="vscode.postMessage({type:'addTest'})">+ Add Test</button>
          </div>
        </div>

        ${
          tests.length === 0
            ? `<div class="card" style="text-align:center;color:var(--vscode-descriptionForeground);">
                 No sample test cases loaded. Click <strong>↻ Sync</strong> or <strong>+ Add Test</strong>.
               </div>`
            : testsHtml
        }
        <script>const vscode = acquireVsCodeApi();</script>
      </body>
    </html>`;
  }
}

function activate(context) {
  viewProvider = new JudgeViewProvider();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('kinetikCph.judgeView', viewProvider)
  );
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      loadFromActiveEditorMeta(editor);
    })
  );
  loadFromActiveEditorMeta(vscode.window.activeTextEditor);
  checkSignalFile();
  signalTimer = setInterval(checkSignalFile, 1000);

  context.subscriptions.push(
    vscode.commands.registerCommand('kinetikCph.runTests', runAllTests),
    vscode.commands.registerCommand('kinetikCph.runInteractive', runInteractiveInTerminal),
    vscode.commands.registerCommand('kinetikCph.submitAndPush', submitSolutionOnly),
    vscode.commands.registerCommand('kinetikCph.pushGithub', pushSolutionToGitHubOnly),
    vscode.commands.registerCommand('kinetikCph.pullLatest', pullLatestFromServer)
  );

  server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${LISTEN_PORT}`);

    if (req.method === 'POST' && reqUrl.pathname === '/load') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', async () => {
        try {
          let problem = JSON.parse(body);
          if (!problem.solutionFile || !fs.existsSync(problem.solutionFile)) {
            problem = materializeStandaloneProblem(problem);
          }
          const key = `${problem.id || ''}:${problem.updatedAt || ''}:${problem.solutionFile || ''}`;
          lastLoadedSignalKey = key;
          await openProblemInEditor(problem, true);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, repoPath: problem.repoPath, solutionFile: problem.solutionFile }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/pending-submit') {
      const idx = localPendingSubmits.findIndex((s) => !s.consumed);
      const job = idx >= 0 ? localPendingSubmits[idx] : null;
      if (job && reqUrl.searchParams.get('consume') === '1') {
        job.consumed = 1;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(job || null));
      return;
    }

    const statusMatch = reqUrl.pathname.match(/^\/submit-status\/(\d+)$/);
    if (statusMatch) {
      const id = Number(statusMatch[1]);
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          try {
            const b = JSON.parse(body || '{}');
            const prev = localSubmitStatuses.get(id) || { id, verdict: '', detail: '', done: false };
            localSubmitStatuses.set(id, {
              ...prev,
              verdict: b.verdict || prev.verdict,
              detail: b.detail !== undefined ? b.detail : prev.detail,
              done: Boolean(b.done),
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
          }
        });
        return;
      }
      const st = localSubmitStatuses.get(id);
      res.writeHead(st ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(st || { error: 'Not found' }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'kinetik-cph-listening' }));
  });

  server.on('error', () => {
    // Signal file watcher handles multi-window sync
  });
  server.listen(LISTEN_PORT, '127.0.0.1');
}

function deactivate() {
  if (signalTimer) clearInterval(signalTimer);
  if (server) {
    try {
      server.close();
    } catch {}
  }
}

module.exports = { activate, deactivate };
