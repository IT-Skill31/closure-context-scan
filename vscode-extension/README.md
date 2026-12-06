# Closure Context Scan for VS Code

Finds memory that is kept alive **only** because a live closure shares its V8 context with a dead one, and shows each leak in the **Problems** panel, on the line where the variable is declared.

```js
function setup() {
  const big = loadHugeData();          // ⚠ "big" keeps 38 MB in memory, but no live closure uses it
  function debug() { return big.length; }
  handlers.push(() => 42);
}
```

ESLint and TypeScript cannot see this kind of leak: it only shows up at runtime. The extension runs your script with Node.js, takes a heap snapshot, and reports the variables that only a dead sibling closure used.

## Commands

| Command | What it does |
|---|---|
| **Scan Current File for Closure Leaks** | Runs the active `.js`/`.mjs`/`.cjs` file and analyzes its heap at exit |
| **Run Script and Scan for Closure Leaks...** | Same, for any script, with a snapshot delay (useful for servers) |
| **Analyze Heap Snapshot...** | Analyzes an existing `.heapsnapshot` (for example one saved from Chrome DevTools) |
| **Clear Results** | Removes the reported problems |

Scripts and snapshots are also available from the Explorer context menu.

## Settings

| Setting | Default | Description |
|---|---|---|
| `closureContextScan.minSize` | `100kb` | Minimum retained size to report |
| `closureContextScan.delay` | `0` | Milliseconds before the snapshot; `0` = when the script exits |
| `closureContextScan.ignore` | `node_modules` | Regex of files to ignore |
| `closureContextScan.timeoutSeconds` | `300` | Stop the scan after this time |
| `closureContextScan.nodePath` | `node` | Node.js 20+ executable (user settings only) |

## Requirements

Node.js 20 or later on your `PATH`, or set `closureContextScan.nodePath`.

## Security

- **Scanning a script runs it.** This is only allowed in [trusted workspaces](https://code.visualstudio.com/docs/editor/workspace-trust). Analyzing an existing snapshot works everywhere.
- `closureContextScan.nodePath` can only be set in your user settings, never by a workspace.
- Heap snapshots contain the full memory of the process, including secrets. Snapshots taken by the extension are written to the OS temp directory and deleted after analysis. Do not commit or share `.heapsnapshot` files.

## Also available as a CLI

```bash
npx closure-context-scan run -- app.js
```

See the [closure-context-scan](https://www.npmjs.com/package/closure-context-scan) package for CI usage (`--fail-on`).
