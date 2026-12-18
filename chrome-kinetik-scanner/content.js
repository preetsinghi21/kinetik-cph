(function () {
  function textWithLineBreaks(el) {
    if (!el) return '';
    const lines = el.querySelectorAll('.test-example-line');
    if (lines.length > 0) {
      return Array.from(lines)
        .map((l) => l.innerText.replace(/\r?\n+$/, ''))
        .join('\n')
        .trim();
    }
    return el.innerText.replace(/\r\n/g, '\n').trim();
  }

  function detectPlatform() {
    const h = location.hostname;
    if (h.includes('codeforces.com')) return 'Codeforces';
    if (h.includes('cses.fi')) return 'CSES';
    if (h.includes('atcoder.jp')) return 'AtCoder';
    if (h.includes('leetcode.com')) return 'LeetCode';
    if (h.includes('codechef.com')) return 'CodeChef';
    if (location.protocol === 'file:') {
      if (/algozenith/i.test(document.title) || /algozenith/i.test(location.href)) return 'AlgoZenith';
      return 'HTML';
    }
    return null;
  }

  function parseAlgoZenithOrHtml() {
    const isAZ = /algozenith/i.test(document.title) || /algozenith/i.test(location.href);
    const platform = isAZ ? 'AlgoZenith' : 'HTML';
    const rawTitle =
      document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
      document.querySelector('h1')?.innerText ||
      document.title ||
      'Problem';
    const problemName = rawTitle
      .replace(/\s*\|\s*AlgoZenith.*$/i, '')
      .replace(/\s*_\s*AlgoZenith.*$/i, '')
      .replace(/\.html$/i, '')
      .trim();

    const tests = [];

    // 1) AlgoZenith Sample Input N / Sample Output N blocks
    const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,label,strong'));
    const inputs = [];
    const outputs = [];
    for (const h of headings) {
      const txt = (h.innerText || '').trim();
      if (/^sample\s*input(\s*\d+)?$/i.test(txt)) {
        const card = h.closest('div[class*="flex-col"]') || h.parentElement?.parentElement;
        const mono = card?.querySelector('.font-mono, pre, code');
        if (mono) inputs.push(textWithLineBreaks(mono));
      } else if (/^sample\s*output(\s*\d+)?$/i.test(txt)) {
        const card = h.closest('div[class*="flex-col"]') || h.parentElement?.parentElement;
        const mono = card?.querySelector('.font-mono, pre, code');
        if (mono) outputs.push(textWithLineBreaks(mono));
      }
    }
    for (let i = 0; i < Math.min(inputs.length, outputs.length); i++) {
      tests.push({ input: inputs[i], output: outputs[i] });
    }

    // 2) Fallback: AlgoZenith right-hand Test Case tab Input/Output or <pre> pairs
    if (tests.length === 0) {
      const pres = Array.from(document.querySelectorAll('pre'));
      for (let i = 0; i + 1 < pres.length; i += 2) {
        const a = textWithLineBreaks(pres[i]);
        const b = textWithLineBreaks(pres[i + 1]);
        if (a && b) tests.push({ input: a, output: b });
      }
    }

    return {
      platform,
      problemId: '',
      problemName,
      url: location.href,
      folderType: 'cp',
      tests,
    };
  }

  function detectJudgeModeFromText(text = '') {
    const t = String(text || '');
    if (
      /any valid solution|multiple\s+(?:valid\s+)?(?:answers|solutions)|print\s+any\s+(?:of them|solution|answer|valid|order)|several\s+solutions|any\s+permutation|any\s+order|special\s+judge/i.test(
        t
      )
    ) {
      return 'multi';
    }
    if (/absolute\s+or\s+relative\s+error\s+(?:does\s+not\s+exceed|less\s+than|at\s+most)|within\s+10\^?[-−]/i.test(t)) {
      return 'float';
    }
    return 'exact';
  }

  function parseProblemPage() {
    const platform = detectPlatform();
    if (!platform) return null;
    const url = location.href.split('#')[0];

    if (platform === 'AlgoZenith' || platform === 'HTML') {
      const parsed = parseAlgoZenithOrHtml();
      return { ...parsed, judgeMode: detectJudgeModeFromText(document.body?.innerText || '') };
    }

    if (platform === 'Codeforces') {
      const titleEl = document.querySelector('.problem-statement .header .title');
      if (!titleEl) return null;
      const rawTitle = titleEl.innerText.trim();
      const contestMatch =
        url.match(/(?:contest|gym)\/(\d+)\/problem\/([A-Za-z0-9]+)/i) ||
        url.match(/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)/i);
      const problemId = contestMatch ? `${contestMatch[1]}${contestMatch[2]}` : rawTitle.split('.')[0].trim();
      const problemName = rawTitle.replace(/^[A-Za-z0-9]+\.\s*/, '').trim();

      const inputs = Array.from(document.querySelectorAll('.sample-test .input pre'));
      const outputs = Array.from(document.querySelectorAll('.sample-test .output pre'));
      const tests = inputs.map((inp, idx) => ({
        input: textWithLineBreaks(inp),
        output: textWithLineBreaks(outputs[idx]),
      }));
      const stmtText = document.querySelector('.problem-statement')?.innerText || '';

      return { platform, problemId, problemName, url, folderType: 'cp', judgeMode: detectJudgeModeFromText(stmtText), tests };
    }

    if (platform === 'CSES') {
      const titleEl = document.querySelector('.title-block h1');
      const taskMatch = url.match(/\/task\/(\d+)/i);
      if (!titleEl || !taskMatch) return null;
      const problemId = taskMatch[1];
      const problemName = titleEl.innerText.trim();

      const pres = Array.from(document.querySelectorAll('.content pre'));
      const tests = [];
      for (let i = 0; i + 1 < pres.length; i += 2) {
        tests.push({
          input: textWithLineBreaks(pres[i]),
          output: textWithLineBreaks(pres[i + 1]),
        });
      }
      const stmtText = document.querySelector('.content')?.innerText || '';
      return { platform, problemId, problemName, url, folderType: 'cp', judgeMode: detectJudgeModeFromText(stmtText), tests };
    }

    if (platform === 'AtCoder') {
      const titleEl = document.querySelector('span.h2');
      const taskMatch = url.match(/\/tasks\/([^/?#]+)/i);
      if (!titleEl || !taskMatch) return null;
      const problemId = taskMatch[1];
      const problemName = titleEl.innerText
        .replace(/^[A-Z0-9]+\s*-\s*/, '')
        .replace(/\s*Editorial$/i, '')
        .trim();

      const tests = [];
      const sections = Array.from(
        document.querySelectorAll('#task-statement .lang-en section, #task-statement section')
      );
      const inputs = [];
      const outputs = [];
      for (const sec of sections) {
        const heading = sec.querySelector('h3')?.innerText || '';
        const pre = sec.querySelector('pre');
        if (!pre) continue;
        if (/sample input/i.test(heading)) inputs.push(textWithLineBreaks(pre));
        else if (/sample output/i.test(heading)) outputs.push(textWithLineBreaks(pre));
      }
      for (let i = 0; i < Math.min(inputs.length, outputs.length); i++) {
        tests.push({ input: inputs[i], output: outputs[i] });
      }
      const stmtText = document.querySelector('#task-statement')?.innerText || '';
      return { platform, problemId, problemName, url, folderType: 'cp', judgeMode: detectJudgeModeFromText(stmtText), tests };
    }

    if (platform === 'LeetCode') {
      const slugMatch = url.match(/leetcode\.com\/problems\/([^/?#]+)/i);
      if (!slugMatch) return null;
      const slug = slugMatch[1];
      const titleNode =
        document.querySelector('[data-cy="question-title"]') ||
        document.querySelector('.text-title-large a') ||
        document.querySelector('a[href*="/problems/' + slug + '"]');
      const rawTitle = (titleNode?.innerText || document.title.replace(/\s*-\s*LeetCode.*/i, '')).trim();
      const numMatch = rawTitle.match(/^(\d+)\.\s*(.+)$/);
      const problemId = numMatch ? numMatch[1] : slug;
      const problemName = numMatch ? numMatch[2] : rawTitle || slug;

      const pres = Array.from(document.querySelectorAll('pre'));
      const tests = [];
      for (const p of pres) {
        const txt = p.innerText || '';
        const inp = txt.match(/Input:\s*([\s\S]*?)\nOutput:/i);
        const out = txt.match(/Output:\s*([\s\S]*?)(?:\nExplanation:|$)/i);
        if (inp && out) {
          tests.push({ input: inp[1].trim(), output: out[1].trim() });
        }
      }
      const stmtText = document.querySelector('[data-track-load="description_content"], .elfjS')?.innerText || '';
      return { platform, problemId, problemName, url, folderType: 'dsa', judgeMode: detectJudgeModeFromText(stmtText), tests };
    }

    if (platform === 'CodeChef') {
      const codeMatch = url.match(/\/problems\/([^/?#]+)/i);
      if (!codeMatch) return null;
      const problemId = codeMatch[1];
      const titleEl = document.querySelector('h1') || document.querySelector('[class*="title"]');
      const problemName = (titleEl?.innerText || problemId).trim();

      const tests = [];
      const pres = Array.from(document.querySelectorAll('pre'));
      for (let i = 0; i + 1 < pres.length; i += 2) {
        tests.push({
          input: textWithLineBreaks(pres[i]),
          output: textWithLineBreaks(pres[i + 1]),
        });
      }
      return { platform, problemId, problemName, url, folderType: 'cp', judgeMode: detectJudgeModeFromText(document.body?.innerText || ''), tests };
    }

    return null;
  }

  function showPageBanner(text, isError = false) {
    const existing = document.getElementById('kinetik-toast');
    if (existing) existing.remove();
    const div = document.createElement('div');
    div.id = 'kinetik-toast';
    div.textContent = text;
    Object.assign(div.style, {
      position: 'fixed',
      bottom: '20px',
      right: '20px',
      zIndex: 999999,
      padding: '10px 16px',
      borderRadius: '8px',
      fontFamily: 'system-ui, sans-serif',
      fontSize: '12px',
      fontWeight: '600',
      color: '#fff',
      background: isError ? '#b91c1c' : '#1f2937',
      border: '1px solid rgba(255,255,255,0.14)',
      boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
    });
    document.body.appendChild(div);
    setTimeout(() => div.remove(), 3500);
  }

  function isAuthOrHumanChallenge(platform) {
    if (/\/(login|enter|signin)/i.test(location.pathname)) return 'Please log in on Chrome first';
    if (platform === 'CSES') {
      const hasForm = Boolean(document.querySelector('form input[type="file"], textarea[name="source"]'));
      const loginLink = document.querySelector('a.account[href="/login"], .header a[href^="/login"]');
      const contentText = document.querySelector('.content')?.innerText || document.body?.innerText || '';
      if (!hasForm && (loginLink || /\bnot found\b|\bplease log in\b/i.test(contentText))) {
        return 'Please log in to CSES in Chrome first';
      }
    }
    const hasTurnstileOrCaptcha = Boolean(
      document.querySelector(
        'iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"], .g-recaptcha, .cf-turnstile'
      )
    );
    if (hasTurnstileOrCaptcha) return 'Verification required in Chrome';
    return null;
  }

  function formatCsesVerdict(rawText = '') {
    const upper = String(rawText || '').trim().toUpperCase();
    if (!upper) return '';
    if (upper === 'ACCEPTED') return 'Accepted!';
    if (upper === 'WRONG ANSWER') return 'Wrong Answer';
    if (upper === 'TIME LIMIT EXCEEDED') return 'Time Limit Exceeded';
    if (upper === 'MEMORY LIMIT EXCEEDED') return 'Memory Limit Exceeded';
    if (upper === 'RUNTIME ERROR') return 'Runtime Error';
    if (upper === 'COMPILE ERROR') return 'Compile Error';
    if (upper === 'OUTPUT LIMIT EXCEEDED') return 'Output Limit Exceeded';
    return upper.charAt(0) + upper.slice(1).toLowerCase();
  }

  function extractCsesResultState() {
    let statusText = '';
    let resultText = '';
    const rows = Array.from(document.querySelectorAll('.summary-table tr, table tr'));
    for (const row of rows) {
      const cells = Array.from(row.querySelectorAll('th, td'));
      if (cells.length < 2) continue;
      const key = (cells[0].innerText || '').trim().toLowerCase();
      const val = (cells[1].innerText || '').trim();
      if (key.includes('status')) statusText = val;
      if (key.includes('result') || key.includes('verdict')) resultText = val;
    }
    if (!resultText) {
      const verdictSpan = document.querySelector('.verdict, .inline-score, .summary-table .full, .summary-table .zero');
      if (verdictSpan) resultText = (verdictSpan.innerText || '').trim();
    }
    const combined = `${statusText} ${resultText} ${document.querySelector('.content')?.innerText || ''}`;
    const finalMatch = combined.match(
      /\b(ACCEPTED|WRONG ANSWER|TIME LIMIT EXCEEDED|MEMORY LIMIT EXCEEDED|RUNTIME ERROR|COMPILE ERROR|OUTPUT LIMIT EXCEEDED)\b/i
    );
    const waiting =
      !finalMatch &&
      (/PENDING|COMPILING|RUNNING|QUEUED|IN QUEUE|TESTING/i.test(combined) ||
        !/READY/i.test(statusText));
    return {
      statusText,
      resultText: finalMatch ? formatCsesVerdict(finalMatch[1]) : resultText,
      waiting,
    };
  }

  function selectCsesLanguage(language = 'cpp') {
    const langSel = document.querySelector('select[name="lang"]');
    const targetLang =
      language === 'py'
        ? /python\s*3|python/i
        : language === 'js'
          ? /node|javascript/i
          : language === 'java'
            ? /^java/i
            : /^c\+\+/i;

    if (langSel) {
      const opts = Array.from(langSel.options);
      const match = opts.find((o) => targetLang.test(o.text) || targetLang.test(o.value));
      if (match && langSel.value !== match.value) {
        langSel.value = match.value;
        langSel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    setTimeout(() => {
      const optSel = document.querySelector('select[name="option"]');
      if (optSel && (language === 'cpp' || language === 'cc')) {
        const opts = Array.from(optSel.options);
        const match =
          opts.find((o) => /c\+\+17/i.test(o.text) || /c\+\+17/i.test(o.value)) ||
          opts.find((o) => /c\+\+20/i.test(o.text) || /c\+\+20/i.test(o.value));
        if (match) {
          optSel.value = match.value;
          optSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }, 120);
  }

  function detectLoggedInCfHandle() {
    const links = Array.from(
      document.querySelectorAll('#header a[href^="/profile/"], .lang-chooser a[href^="/profile/"], a[href^="/profile/"]')
    );
    for (const a of links) {
      if (a.closest('#sidebar, .datatable, .roundbox, .recent-actions')) continue;
      const m = a.getAttribute('href')?.match(/^\/profile\/([^/?#]+)/);
      if (m) return m[1];
    }
    return '';
  }

  async function processActiveSubmitJob(attempt = 0) {
    const platform = detectPlatform();
    if (!platform) return;
    const stored = await chrome.storage.local.get(['activeSubmitJob', 'watchingVerdictJob']);

    // 1) Watch live verdict on Codeforces / CSES / AtCoder result/status page
    if (stored.watchingVerdictJob && stored.watchingVerdictJob.platform === platform) {
      const wJob = stored.watchingVerdictJob;
      if (platform === 'Codeforces' && /\/(status|my)/i.test(location.pathname)) {
        const cfHandle = detectLoggedInCfHandle();
        const pollRow = () => {
          const row = document.querySelector('table.status-frame-datatable tr[data-submission-id]');
          const cell = row?.querySelector('td.status-cell');
          if (!cell) return false;
          const subId = row.getAttribute('data-submission-id') || '';
          const text = cell.innerText.trim();
          const verdictAttr = (cell.getAttribute('submissionverdict') || '').toUpperCase();
          const waiting = verdictAttr === 'TESTING' || /in queue|running|testing/i.test(text);
          chrome.runtime.sendMessage({
            type: 'UPDATE_SUBMIT_STATUS',
            id: wJob.id,
            statusBase: wJob.statusBase,
            payload: {
              verdict: text,
              detail: subId ? `Submission #${subId}` : 'Codeforces Judge',
              done: !waiting,
              cfHandle,
              cfSubmissionId: subId,
            },
          });
          if (!waiting) {
            chrome.storage.local.remove('watchingVerdictJob');
            showPageBanner(`Codeforces: ${text}`);
            return true;
          }
          return false;
        };
        if (!pollRow()) {
          const timer = setInterval(() => {
            if (pollRow()) clearInterval(timer);
          }, 1200);
          setTimeout(() => clearInterval(timer), 90000);
        }
      } else if (platform === 'CSES' && /\/problemset\/result\/(\d+)/i.test(location.pathname)) {
        const subMatch = location.pathname.match(/\/problemset\/result\/(\d+)/i);
        const subId = subMatch ? subMatch[1] : '';
        const pollCses = () => {
          const st = extractCsesResultState();
          const label = st.resultText || (st.statusText ? `CSES: ${st.statusText}` : 'Submitted · Judging on CSES...');
          chrome.runtime.sendMessage({
            type: 'UPDATE_SUBMIT_STATUS',
            id: wJob.id,
            statusBase: wJob.statusBase,
            payload: {
              verdict: label,
              detail: subId ? `Submission #${subId}` : 'CSES Judge',
              done: !st.waiting,
            },
          });
          if (!st.waiting) {
            chrome.storage.local.remove('watchingVerdictJob');
            showPageBanner(`CSES: ${label}`, /wrong|error|exceeded/i.test(label));
            return true;
          }
          return false;
        };
        if (!pollCses()) {
          const timer = setInterval(() => {
            if (pollCses()) clearInterval(timer);
          }, 1200);
          setTimeout(() => clearInterval(timer), 90000);
        }
      } else if (platform === 'AtCoder' && /\/submissions/i.test(location.pathname)) {
        const pollAtCoder = () => {
          const td = document.querySelector('table tbody tr td span.label');
          if (!td) return false;
          const text = td.innerText.trim();
          const waiting = /WJ|Judging/i.test(text);
          chrome.runtime.sendMessage({
            type: 'UPDATE_SUBMIT_STATUS',
            id: wJob.id,
            statusBase: wJob.statusBase,
            payload: { verdict: text, detail: 'AtCoder Judge', done: !waiting },
          });
          if (!waiting) {
            chrome.storage.local.remove('watchingVerdictJob');
            showPageBanner(`AtCoder: ${text}`);
            return true;
          }
          return false;
        };
        if (!pollAtCoder()) {
          const timer = setInterval(() => {
            if (pollAtCoder()) clearInterval(timer);
          }, 1500);
          setTimeout(() => clearInterval(timer), 90000);
        }
      }
    }

    // 2) Auto-fill & submit pending job
    const job = stored.activeSubmitJob;
    if (!job || !job.code || job.platform.toLowerCase() !== platform.toLowerCase()) return;

    const gateReason = isAuthOrHumanChallenge(platform);
    if (gateReason) {
      chrome.runtime.sendMessage({
        type: 'UPDATE_SUBMIT_STATUS',
        id: job.id,
        statusBase: job.statusBase,
        payload: { verdict: gateReason, detail: 'Action needed in Chrome', done: true },
      });
      chrome.runtime.sendMessage({ type: 'FOCUS_MY_TAB' });
      showPageBanner(gateReason, true);
      await chrome.storage.local.remove('activeSubmitJob');
      return;
    }

    const fileInput =
      platform === 'CSES'
        ? document.querySelector('form input[type="file"][name="task"], form input[type="file"][name="file"], form input[type="file"]')
        : null;

    const textarea =
      document.querySelector('#sourceCodeTextarea') ||
      document.querySelector('textarea[name="source"]') ||
      document.querySelector('textarea[name="sourceCode"]') ||
      document.querySelector('#sourceCode textarea');

    let filled = false;
    if (fileInput) {
      try {
        selectCsesLanguage(job.language || 'cpp');
        const ext = (job.language || 'cpp').replace(/^\./, '');
        const fname = `${job.problem_id || 'solution'}.${ext}`;
        const dt = new DataTransfer();
        dt.items.add(new File([job.code], fname, { type: 'text/plain' }));
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event('input', { bubbles: true }));
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        filled = fileInput.files && fileInput.files.length > 0;
      } catch {
        filled = false;
      }
    } else if (textarea) {
      textarea.value = job.code;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new Event('change', { bubbles: true }));
      filled = true;
    } else if (window.ace) {
      try {
        const editorEl = document.querySelector('.ace_editor');
        if (editorEl) {
          window.ace.edit(editorEl).setValue(job.code, -1);
          filled = true;
        }
      } catch {}
    }

    if (!filled) {
      if (attempt < 2) {
        setTimeout(() => processActiveSubmitJob(attempt + 1), 1100);
        return;
      }
      chrome.runtime.sendMessage({
        type: 'UPDATE_SUBMIT_STATUS',
        id: job.id,
        statusBase: job.statusBase,
        payload: {
          verdict: 'Could not auto-fill submit form — submit manually in Chrome',
          detail: platform,
          done: true,
        },
      });
      chrome.runtime.sendMessage({ type: 'FOCUS_MY_TAB' });
      showPageBanner(`KinetikCP: Paste/upload your ${platform} solution in Chrome`, true);
      await chrome.storage.local.remove('activeSubmitJob');
      return;
    }

    const toggleEditor = document.querySelector('#toggleEditorCheckbox');
    if (toggleEditor && toggleEditor.checked) {
      toggleEditor.click();
      if (textarea) {
        textarea.value = job.code;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    const submitBtn =
      document.querySelector('#singlePageSubmitButton') ||
      document.querySelector('form.submit-form input[type="submit"]') ||
      document.querySelector('form[action*="submit"] input[type="submit"]') ||
      document.querySelector('.content form input[type="submit"]') ||
      document.querySelector('form input[type="submit"]') ||
      document.querySelector('button#submit');

    await chrome.storage.local.remove('activeSubmitJob');

    if (submitBtn) {
      const cfHandle = platform === 'Codeforces' ? detectLoggedInCfHandle() : '';
      await chrome.storage.local.set({
        watchingVerdictJob: {
          id: job.id,
          platform: job.platform,
          problemId: job.problem_id,
          statusBase: job.statusBase,
        },
      });
      chrome.runtime.sendMessage({
        type: 'UPDATE_SUBMIT_STATUS',
        id: job.id,
        statusBase: job.statusBase,
        payload: {
          verdict: 'Submitted · Waiting for judge...',
          detail: platform,
          done: false,
          cfHandle,
        },
      });
      showPageBanner('KinetikCP: Submitting solution...');
      // Small delay on CSES so language option select settles before form submit
      setTimeout(() => submitBtn.click(), platform === 'CSES' ? 180 : 0);
    } else {
      chrome.runtime.sendMessage({
        type: 'UPDATE_SUBMIT_STATUS',
        id: job.id,
        statusBase: job.statusBase,
        payload: { verdict: 'Code filled — click Submit in Chrome', detail: platform, done: true },
      });
    }
  }

  function attachSubmitWatcher() {
    const platform = detectPlatform();
    if (!platform) return;

    document.addEventListener(
      'submit',
      (e) => {
        const form = e.target;
        if (!(form instanceof HTMLFormElement)) return;
        const textarea =
          form.querySelector('#sourceCodeTextarea') ||
          form.querySelector('textarea[name="source"]') ||
          form.querySelector('textarea[name="sourceCode"]') ||
          form.querySelector('textarea');
        if (!textarea || !textarea.value.trim()) return;

        const meta = parseProblemPage() || {
          platform,
          problemId: form.querySelector('input[name="submittedProblemCode"]')?.value || '',
          problemName: document.title.split('-')[0].trim(),
          url: location.href,
          folderType: platform === 'LeetCode' ? 'dsa' : 'cp',
        };

        chrome.runtime.sendMessage({
          type: 'AUTO_PUSH_GITHUB',
          payload: {
            ...meta,
            code: textarea.value,
            language: 'cpp',
            verdict: 'Submitted from Browser',
          },
        });
      },
      true
    );
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'SCAN_PROBLEM') {
      const parsed = parseProblemPage();
      sendResponse({ ok: Boolean(parsed), problem: parsed });
    }
  });

  setTimeout(processActiveSubmitJob, 900);
  attachSubmitWatcher();

  // Auto-verify LeetCode ReadMe token when user visits or edits leetcode.com/settings/profile/ or /u/<user>/
  if (detectPlatform() === 'LeetCode') {
    const triedTokens = new Set();
    const checkLeetCodeReadMe = async () => {
      if (!/\/(settings\/profile|u\/|profile)/i.test(location.pathname)) return;
      const text = document.body?.innerText || '';
      const matches = text.match(/cpv-[a-f0-9]{8}/gi);
      if (!matches || matches.length === 0) return;

      let username = '';
      const uMatch = location.pathname.match(/^\/u\/([^/?#]+)/i);
      if (uMatch) username = uMatch[1];

      if (!username) {
        try {
          const gRes = await fetch('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: 'query { userStatus { username isSignedIn } }' }),
          });
          const gJson = await gRes.json();
          if (gJson?.data?.userStatus?.isSignedIn) {
            username = gJson.data.userStatus.username || '';
          }
        } catch {
          // ignore
        }
      }
      if (!username) return;

      for (const tok of new Set(matches.map((m) => m.toLowerCase()))) {
        const key = `${username}:${tok}`;
        if (triedTokens.has(key)) continue;
        triedTokens.add(key);
        chrome.runtime.sendMessage(
          { type: 'VERIFY_LEETCODE_README', payload: { username, token: tok } },
          (res) => {
            if (res?.ok && res.data?.verified) {
              showPageBanner(`KinetikCP: LeetCode (@${username}) verified via ReadMe!`);
            } else {
              triedTokens.delete(key);
            }
          }
        );
      }
    };

    setTimeout(checkLeetCodeReadMe, 1200);
    setInterval(checkLeetCodeReadMe, 3000);
  }

  // Auto-sync CSES solved count when user visits cses.fi/user/<id>
  if (detectPlatform() === 'CSES') {
    const syncCsesFromBrowser = async () => {
      const m = location.pathname.match(/^\/user\/(\d+)/i);
      if (!m) return;
      const csesId = m[1];
      let solvedCount = null;
      try {
        const psRes = await fetch('/problemset/');
        if (psRes.ok) {
          const psHtml = await psRes.text();
          const doc = new DOMParser().parseFromString(psHtml, 'text/html');
          solvedCount = doc.querySelectorAll('.task-score.full').length;
        }
      } catch {
        solvedCount = null;
      }
      if (solvedCount === null) return;
      chrome.runtime.sendMessage({
        type: 'VERIFY_CSES_BROWSER',
        payload: { csesId, solvedCount },
      });
    };

    setTimeout(syncCsesFromBrowser, 1000);
  }
})();
