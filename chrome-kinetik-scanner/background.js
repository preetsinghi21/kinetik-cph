const COMPANION_BASE = 'http://127.0.0.1:3001';
const VSCODE_BASE = 'http://127.0.0.1:27122';

async function apiJson(url, method = 'GET', payload = null, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    };
    if (payload !== null) opts.body = JSON.stringify(payload);
    const res = await fetch(url, opts);
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function getPlatformHost(platform = '') {
  const p = String(platform).toLowerCase();
  if (p.includes('codeforces')) return 'codeforces.com';
  if (p.includes('leetcode')) return 'leetcode.com';
  if (p.includes('cses')) return 'cses.fi';
  if (p.includes('atcoder')) return 'atcoder.jp';
  if (p.includes('codechef')) return 'codechef.com';
  return '';
}

async function pollPendingSubmit() {
  try {
    let job = null;
    let statusBase = `${COMPANION_BASE}/api/companion`;

    try {
      job = await apiJson(`${COMPANION_BASE}/api/companion/pending-submit?consume=1`, 'GET', null, 800);
    } catch {
      job = null;
    }

    if (!job || !job.code) {
      try {
        job = await apiJson(`${VSCODE_BASE}/pending-submit?consume=1`, 'GET', null, 800);
        if (job && job.code) statusBase = VSCODE_BASE;
      } catch {
        job = null;
      }
    }

    if (!job || !job.code) return;

    await chrome.storage.local.set({ activeSubmitJob: { ...job, statusBase } });
    const targetUrl = job.submit_url || job.url;
    if (!targetUrl) return;

    await apiJson(
      `${statusBase}/submit-status/${job.id}`,
      'POST',
      {
        verdict: 'Opening submit page in Chrome...',
        detail: job.platform,
        done: false,
      },
      1500
    ).catch(() => {});

    // Reuse the existing tab where the problem was opened so user sees it submit properly
    const stored = await chrome.storage.local.get(['lastProblemTabMap']);
    const tabMap = stored.lastProblemTabMap || {};
    const mapKey = `${(job.platform || '').toLowerCase()}:${(job.problem_id || '').toLowerCase()}`;
    const preferredTabId = tabMap[mapKey];

    const allTabs = await chrome.tabs.query({});
    const host = getPlatformHost(job.platform);
    let targetTab =
      allTabs.find((t) => t.id === preferredTabId) ||
      allTabs.find((t) => t.url && job.url && t.url.includes(job.url)) ||
      allTabs.find((t) => t.url && host && t.url.includes(host));

    if (targetTab) {
      const sameUrl = (targetTab.url || '').split('#')[0] === targetUrl.split('#')[0];
      if (sameUrl) {
        await chrome.tabs.update(targetTab.id, { active: true });
        await chrome.tabs.reload(targetTab.id);
      } else {
        await chrome.tabs.update(targetTab.id, { url: targetUrl, active: true });
      }
      await chrome.windows.update(targetTab.windowId, { focused: true, drawAttention: true }).catch(() => {});
    } else {
      const win = await chrome.windows.create({ url: targetUrl, focused: true }).catch(() => null);
      if (!win) await chrome.tabs.create({ url: targetUrl, active: true });
    }
  } catch {
    // server offline or idle
  }
}

chrome.alarms.create('kinetik-poll', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'kinetik-poll') pollPendingSubmit();
});
setInterval(pollPendingSubmit, 1500);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'SEND_PROBLEM_TO_VSCODE') {
    const p = msg.payload || {};
    if (msg.tabId) {
      chrome.storage.local.get(['lastProblemTabMap'], (s) => {
        const map = s.lastProblemTabMap || {};
        const key = `${(p.platform || '').toLowerCase()}:${(p.problemId || '').toLowerCase()}`;
        map[key] = msg.tabId;
        chrome.storage.local.set({ lastProblemTabMap: map });
      });
    }
    (async () => {
      try {
        const data = await apiJson(`${COMPANION_BASE}/api/companion/problem`, 'POST', p, 1200);
        sendResponse({ ok: true, data });
        return;
      } catch {
        // Standalone fallback directly to VS Code extension listener (:27122)
      }
      try {
        const data = await apiJson(`${VSCODE_BASE}/load`, 'POST', p, 3000);
        sendResponse({ ok: true, data: { ...data, mode: 'standalone' } });
      } catch {
        sendResponse({
          ok: false,
          error: 'Could not reach VS Code Kinetik CPH (127.0.0.1:27122). Make sure VS Code is open.',
        });
      }
    })();
    return true;
  }

  if (msg.type === 'AUTO_PUSH_GITHUB') {
    apiJson(`${COMPANION_BASE}/api/github/push`, 'POST', msg.payload, 3000)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'UPDATE_SUBMIT_STATUS') {
    const primaryBase = msg.statusBase || `${COMPANION_BASE}/api/companion`;
    apiJson(`${primaryBase}/submit-status/${msg.id}`, 'POST', msg.payload, 2500)
      .then((data) => sendResponse({ ok: true, data }))
      .catch(async (err) => {
        if (primaryBase !== VSCODE_BASE) {
          try {
            const data = await apiJson(`${VSCODE_BASE}/submit-status/${msg.id}`, 'POST', msg.payload, 2500);
            sendResponse({ ok: true, data });
            return;
          } catch {}
        }
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (msg.type === 'VERIFY_LEETCODE_README') {
    apiJson(`${COMPANION_BASE}/api/platforms/leetcode/verify-readme`, 'POST', msg.payload, 2500)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'VERIFY_CSES_BROWSER') {
    apiJson(`${COMPANION_BASE}/api/platforms/cses/verify-browser`, 'POST', msg.payload, 2500)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'FOCUS_MY_TAB' && sender.tab?.id) {
    chrome.tabs.update(sender.tab.id, { active: true });
    sendResponse({ ok: true });
    return false;
  }
});
