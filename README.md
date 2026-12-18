# Kinetik CPH — Chrome Scanner & VS Code Problem Judge

Two standalone companion extensions that let you scan competitive programming & DSA problems from Chrome directly into VS Code, test locally (including multi-answer & float judges), submit back through Chrome with live judge verdicts, and push clean solutions to GitHub.

> Works completely standalone between Chrome and VS Code (`127.0.0.1:27122`) — no external backend required.

---

## What's Inside

- **`chrome-kinetik-scanner/`** — Chrome Manifest V3 extension to parse problem statements & sample test cases and drive browser submission / verdict watching.
- **`vscode-kinetik-cph/`** — VS Code extension providing the **Kinetik CPH** sidebar (`Run Tests`, `Run Interactive`, `Submit`, `Push GitHub`, custom test editing, and Judge Modes).

### Supported Platforms

- **Codeforces** (Problemset, Contests, Gym — auto-submit + live judge verdict)
- **CSES** (Tasks — auto-attaches file on submit + live `/problemset/result/` verdict)
- **AtCoder** (Tasks — auto-submit + submission verdict watching)
- **LeetCode** & **CodeChef** (Scan sample test cases + open/push solutions)
- **Local `.html` / AlgoZenith saved files** (`file://` scanning + GitHub push)

---

## 1. Install the Chrome Extension

1. Clone this repository:
   ```bash
   git clone https://github.com/preetsinghi21/kinetik-cph.git
   ```
2. Open Chrome and go to `chrome://extensions`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `chrome-kinetik-scanner` folder.
5. *(Optional, for local `.html` problem files)* Click **Details** on the extension and turn on **Allow access to file URLs**.
6. Pin **KinetikCP Scanner** to your Chrome toolbar for one-click access.

---

## 2. Install the VS Code Extension

### Linux / macOS
Symlink (or copy) `vscode-kinetik-cph` into your VS Code extensions directory:

```bash
ln -s "$(pwd)/vscode-kinetik-cph" ~/.vscode/extensions/kinetik-cph-1.0.0
```

### Windows (PowerShell as Admin, or copy folder)
```powershell
Copy-Item -Recurse .\vscode-kinetik-cph "$env:USERPROFILE\.vscode\extensions\kinetik-cph-1.0.0"
```

Then in VS Code, press **`Ctrl+Shift+P`** (`Cmd+Shift+P` on macOS) and run **`Developer: Reload Window`**.  
You will see the **K** icon (**Kinetik CPH**) in the VS Code Activity Bar.

> **Requirements:** `g++` (for `.cpp`), `python3` (for `.py`), or `node` (for `.js`) installed on your `PATH`.

---

## 3. Configure GitHub Push & Preferences (VS Code Settings)

Open VS Code Settings (`Ctrl+,`) and search for **`Kinetik CPH`**:

| Setting | Description | Default |
|---|---|---|
| `kinetikCph.githubRepo` | Target repository (`owner/repo`) for **Push GitHub** | `""` |
| `kinetikCph.githubBranch` | Target branch name | `"main"` |
| `kinetikCph.githubToken` | GitHub PAT (`repo` scope). Leave blank if using `gh auth login` | `""` |
| `kinetikCph.solutionsDir` | Where solution files are saved (blank = `<workspace>/solutions` or `~/KinetikCP-Solutions`) | `""` |
| `kinetikCph.defaultLanguage` | Starter file language (`cpp`, `py`, `js`) | `"cpp"` |
| `kinetikCph.authorName` | Author name in generated solution headers (blank = `git config user.name` or OS user) | `""` |

> Tip: If you have GitHub CLI authenticated (`gh auth login`), you don't need to paste any token — just set `kinetikCph.githubRepo`!

---

## 4. How to Use

1. **Open any problem** in Chrome (e.g. Codeforces, CSES, AtCoder, LeetCode, CodeChef).
2. Click the **KinetikCP Scanner** extension icon → **Scan Problem → Open in VS Code**.
   - VS Code creates `<solutionsDir>/<cp|dsa>/<Platform>/<id>_<Problem>/<id>_<Problem>.cpp`, opens the editor, and loads all sample test cases into the **Kinetik CPH** sidebar.
3. **Test locally**:
   - **Run Tests**: Compiles and runs all sample/custom tests with timing and status (`AC`, `WA`, `TLE`, `RE`, `CE`).
   - **Judge Mode dropdown**: Switch between `Exact`, `Multi-Answer` (handles problems with multiple valid outputs such as palindrome rearrangements or constructive problems), `Any Line Order`, `Any Token Order`, and `Float (1e-6)`.
   - **Run Interactive**: Compiles and runs inside a real interactive VS Code terminal so you can type custom stdin directly.
4. **Submit**:
   - Click **Submit** in VS Code → Chrome opens/focuses the submit page, fills/attaches your solution, submits (when logged in & no CAPTCHA), and streams the live judge verdict back to VS Code.
5. **Push to GitHub**:
   - Click **Push GitHub** → commits `<cp|dsa>/<Platform>/<id>_<Problem>/<id>_<Problem>.<ext>` directly into your configured repository.
