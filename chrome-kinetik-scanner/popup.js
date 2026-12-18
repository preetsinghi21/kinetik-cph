const titleEl = document.getElementById('title');
const metaEl = document.getElementById('meta');
const statusEl = document.getElementById('status');
const scanBtn = document.getElementById('scanBtn');

let currentProblem = null;
let currentTabId = null;

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs[0];
  if (!tab) return;
  currentTabId = tab.id;
  chrome.tabs.sendMessage(tab.id, { type: 'SCAN_PROBLEM' }, (res) => {
    if (chrome.runtime.lastError || !res?.ok || !res.problem) {
      const isFile = (tab.url || '').startsWith('file://');
      titleEl.textContent = 'No supported problem detected';
      metaEl.textContent = isFile
        ? 'For local .html files, enable "Allow access to file URLs" in chrome://extensions → Details, then refresh the tab.'
        : 'Open a problem page on Codeforces, CSES, AtCoder, LeetCode, CodeChef, or AlgoZenith HTML.';
      scanBtn.disabled = true;
      scanBtn.style.opacity = '0.5';
      return;
    }
    currentProblem = res.problem;
    titleEl.textContent = `${currentProblem.problemId ? currentProblem.problemId + ' · ' : ''}${currentProblem.problemName}`;
    metaEl.textContent = `${currentProblem.platform} · ${currentProblem.tests.length} sample test(s)`;
  });
});

scanBtn.addEventListener('click', () => {
  if (!currentProblem) return;
  statusEl.className = 'status';
  statusEl.textContent = 'Sending to VS Code...';
  chrome.runtime.sendMessage(
    { type: 'SEND_PROBLEM_TO_VSCODE', payload: currentProblem, tabId: currentTabId },
    (res) => {
      if (!res?.ok) {
        statusEl.className = 'status err';
        statusEl.textContent = res?.error || 'Could not reach VS Code Kinetik CPH (127.0.0.1:27122).';
        return;
      }
      statusEl.textContent = `Opened in VS Code (${res.data.repoPath || 'Kinetik CPH'})`;
    }
  );
});
