'use strict';
// VS Code front end for closure-context-scan.
// The scan always runs in a separate Node.js process (the CLI with --json):
// heap snapshots can be huge and must not block the extension host.

const vscode = require('vscode');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const SOURCE = 'closure-context-scan';
const MAX_STDOUT = 50 * 1024 * 1024; // the JSON report is small; anything bigger is an error
const SIZE_RE = /^\d+(\.\d+)?\s*(b|kb|mb|gb)?$/i;

let diagnostics;
let output;

function activate(context) {
  diagnostics = vscode.languages.createDiagnosticCollection(SOURCE);
  output = vscode.window.createOutputChannel('Closure Context Scan');
  context.subscriptions.push(
    diagnostics,
    output,
    vscode.commands.registerCommand('closureContextScan.scanActiveFile', scanActiveFile),
    vscode.commands.registerCommand('closureContextScan.scanFile', scanFile),
    vscode.commands.registerCommand('closureContextScan.analyzeSnapshot', analyzeSnapshot),
    vscode.commands.registerCommand('closureContextScan.clear', () => diagnostics.clear()),
  );
}

function deactivate() {}

// ---------- commands ----------

async function scanActiveFile() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') {
    vscode.window.showWarningMessage('Open a JavaScript file on disk first.');
    return;
  }
  if (editor.document.isDirty) await editor.document.save();
  await runScan(editor.document.uri, { delay: config().get('delay') });
}

async function scanFile(uri) {
  if (!(uri instanceof vscode.Uri)) {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: 'Run and scan',
      filters: { JavaScript: ['js', 'mjs', 'cjs'] },
    });
    if (!picked) return;
    uri = picked[0];
  }
  const answer = await vscode.window.showInputBox({
    title: 'Snapshot delay',
    prompt: 'Milliseconds before the snapshot (0 = when the script exits). Use a delay for servers.',
    value: String(config().get('delay') || 0),
    validateInput: (v) => (/^\d{1,7}$/.test(v.trim()) ? null : 'Enter a whole number of milliseconds.'),
  });
  if (answer === undefined) return;
  await runScan(uri, { delay: Number(answer.trim()) });
}

async function analyzeSnapshot(uri) {
  if (!(uri instanceof vscode.Uri)) {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: 'Analyze',
      filters: { 'Heap snapshot': ['heapsnapshot'] },
    });
    if (!picked) return;
    uri = picked[0];
  }
  await execute(['analyze', uri.fsPath], path.basename(uri.fsPath), path.dirname(uri.fsPath));
}

async function runScan(uri, { delay }) {
  // Running a script executes workspace code: never in an untrusted workspace.
  if (!vscode.workspace.isTrusted) {
    vscode.window.showWarningMessage('Scanning a script runs it. Trust this workspace first.');
    return;
  }
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  const cwd = folder ? folder.uri.fsPath : path.dirname(uri.fsPath);
  const args = ['run'];
  if (delay > 0) args.push('--delay', String(Math.min(delay, 3600000)));
  args.push('--', uri.fsPath);
  await execute(args, path.basename(uri.fsPath), cwd);
}

// ---------- process ----------

function config() {
  return vscode.workspace.getConfiguration('closureContextScan');
}

function cliPath() {
  // Packaged extension: ./cli (copied at build time). Development: repository root.
  const bundled = path.join(__dirname, 'cli', 'bin', 'cli.js');
  return fs.existsSync(bundled) ? bundled : path.join(__dirname, '..', 'bin', 'cli.js');
}

function commonArgs() {
  const args = ['--json'];
  const minSize = String(config().get('minSize') || '').trim();
  if (minSize && SIZE_RE.test(minSize)) args.push('--min-size', minSize);
  const ignore = String(config().get('ignore') || '').trim();
  if (ignore) {
    try { new RegExp(ignore); args.push('--ignore', ignore); } catch {
      output.appendLine(`Ignoring invalid "closureContextScan.ignore" pattern: ${ignore}`);
    }
  }
  return args;
}

function execute(cmdArgs, label, cwd) {
  // nodePath is machine-scoped in package.json, so a workspace cannot point it elsewhere.
  const node = config().inspect('nodePath')?.globalValue || 'node';
  const [cmd, ...rest] = cmdArgs;
  const args = [cliPath(), cmd, ...commonArgs(), ...rest];
  const timeoutMs = (config().get('timeoutSeconds') || 300) * 1000;

  output.appendLine(`\n[${new Date().toLocaleTimeString()}] Scanning ${label}…`);

  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Closure Context Scan: ${label}`, cancellable: true },
    (progress, token) => new Promise((resolve) => {
      progress.report({ message: cmd === 'run' ? 'running script and taking snapshot…' : 'analyzing snapshot…' });
      let stdout = '';
      let tooBig = false;
      let child;
      try {
        // shell: false — arguments are passed as an array, never through a shell.
        child = spawn(node, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        fail(`Could not start Node.js (${node}): ${err.message}`);
        return resolve();
      }
      const timer = setTimeout(() => { output.appendLine('Timed out.'); child.kill(); }, timeoutMs);
      token.onCancellationRequested(() => { output.appendLine('Cancelled.'); child.kill(); });

      child.stdout.on('data', (d) => {
        if (tooBig) return;
        stdout += d;
        if (stdout.length > MAX_STDOUT) { tooBig = true; child.kill(); }
      });
      child.stderr.on('data', (d) => output.append(String(d)));
      child.on('error', (err) => {
        clearTimeout(timer);
        fail(err.code === 'ENOENT'
          ? `Node.js not found ("${node}"). Install Node.js 20+ or set "closureContextScan.nodePath" in your user settings.`
          : `Scan failed: ${err.message}`);
        resolve();
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (token.isCancellationRequested) return resolve();
        let report;
        try { report = JSON.parse(stdout); } catch {
          fail(tooBig ? 'Scan output too large.' : `Scan failed (exit code ${code}). See the output panel for details.`);
          return resolve();
        }
        show(report);
        resolve();
      });
    }),
  );
}

function fail(message) {
  output.appendLine(message);
  vscode.window.showErrorMessage(message, 'Show output').then((c) => c && output.show(true));
}

// ---------- results ----------

function fmt(n) {
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

// Script names in heap snapshots: absolute paths, or file:// URLs turned into "/C:/..." by the CLI.
function toUri(file) {
  if (typeof file !== 'string' || !file) return null;
  let p = file;
  if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
  if (!path.isAbsolute(p)) return null;
  try { p = decodeURIComponent(p); } catch { /* keep as is */ }
  return vscode.Uri.file(p);
}

function pos(line, column) {
  return new vscode.Position(Math.max(0, (Number(line) || 1) - 1), Math.max(0, (Number(column) || 1) - 1));
}

function show(report) {
  diagnostics.clear();
  const findings = Array.isArray(report.findings) ? report.findings : [];
  const byFile = new Map();

  for (const f of findings) {
    const uri = toUri(f.file);
    const name = String(f.variable);
    const line = f.variableLine ?? f.declaredLine ?? 1;
    const start = pos(line, f.variableLine ? f.variableColumn : 1);
    const range = new vscode.Range(start, f.variableLine ? start.translate(0, name.length) : start.translate(0, 1000));
    const alive = (f.aliveClosures || [])[0];
    const others = f.aliveCount > 1 ? ` and ${f.aliveCount - 1} other closure(s)` : '';
    const message =
      `"${name}" keeps ${fmt(f.retainedSize)} in memory${f.instances > 1 ? ` across ${f.instances} contexts` : ''}, ` +
      `but no live closure uses it. It is kept alive by closure ${alive ? alive.name : '?'}${others}, ` +
      `which shares its scope. Fix: move "${name}" into a separate function, pass it as a parameter, or set it to null after use.`;

    output.appendLine(`- ${message}`);
    if (!uri) continue;

    const d = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Warning);
    d.source = SOURCE;
    d.code = 'dead-closure-context';
    const related = [];
    for (const a of (f.aliveClosures || []).slice(0, 5)) {
      const au = toUri(a.file);
      if (au) related.push(new vscode.DiagnosticRelatedInformation(new vscode.Location(au, pos(a.line, a.column)), `Live closure ${a.name} keeps the context alive`));
    }
    for (const u of f.deadUsers || []) {
      related.push(new vscode.DiagnosticRelatedInformation(new vscode.Location(uri, pos(u.line, 1)), `${u.name} used "${name}" but no longer exists`));
    }
    d.relatedInformation = related;

    const key = uri.toString();
    if (!byFile.has(key)) byFile.set(key, { uri, list: [] });
    byFile.get(key).list.push(d);
  }
  for (const { uri, list } of byFile.values()) diagnostics.set(uri, list);

  const total = findings.reduce((s, f) => s + (Number(f.retainedSize) || 0), 0);
  const summary = findings.length
    ? `${findings.length} closure leak(s) found, ${fmt(total)} wasted.`
    : `No closure leak found (heap ${fmt(report.totalHeap || 0)}, ${report.contextsScanned || 0} contexts scanned).`;
  output.appendLine(summary);
  if (findings.length) {
    vscode.window.showWarningMessage(summary, 'Show problems').then((c) => c && vscode.commands.executeCommand('workbench.actions.view.problems'));
  } else {
    vscode.window.showInformationMessage(summary);
  }
}

module.exports = { activate, deactivate };
