# closure-context-scan

Finds memory that is kept alive **only** because a live closure shares its V8 context with a dead one.

## The bug it targets

```js
function setup() {
  const big = loadHugeData();
  const small = 42;
  function debug() { return big.length; } // never kept
  handlers.push(() => small);              // kept, never touches big
}
```

V8 creates **one context** per scope, shared by every closure in that scope. Because `debug` reads `big`, `big` is stored in that context. The arrow function that is kept alive keeps the context alive, and therefore `big`, even though it never uses it.

ESLint and TypeScript cannot see this. In DevTools you only get a `system / Context` entry, with no hint of which code is responsible.

## What the tool does

1. Takes a heap snapshot (`.heapsnapshot`) of your program.
2. Computes the dominator tree: how much memory would be freed if a given object went away.
3. For each closure context, finds the **live** closures that can read it. It reads their source code (embedded in the snapshot) and lists the variables they actually use.
4. Reports a context variable when all three conditions hold:
   - no live closure uses it;
   - the context is the only path keeping it in memory;
   - its retained size is above the threshold.
5. Tells you where it is declared and which (now gone) function used it.

## Usage

```bash
npm i -D closure-context-scan
```

```json
"scripts": {
  "mem:closures": "closure-context-scan run -- src/index.js",
  "mem:closures:server": "closure-context-scan run --delay 5000 -- server.js",
  "mem:closures:ci": "closure-context-scan run --fail-on 5mb -- scripts/scenario.js"
}
```

Or without installing: `npx closure-context-scan run -- app.js`.

Prefer your editor? The **Closure Context Scan** VS Code extension shows the same results in the Problems panel (see [`vscode-extension/`](vscode-extension/)).

Requires Node.js 20 or later.

| Command / option | Description |
|---|---|
| `run -- <script> [args]` | Runs the script and takes the snapshot at exit, or after `--delay` |
| `analyze <file.heapsnapshot>` | Analyzes an existing snapshot (including one taken in DevTools) |
| `--delay <ms>` | For servers: take the snapshot after this delay, then stop |
| `--min-size <size>` | Reporting threshold, `100kb` by default |
| `--fail-on <size>` | Exit with code 1 if the total wasted memory exceeds this size (CI) |
| `--ignore <regex>` | Ignore matching files, e.g. `node_modules` |
| `--json` | JSON output |
| `--keep <file>` | Keep the snapshot at this path |

On an already running process (Linux/macOS): `node --require closure-context-scan/src/register.js app.js`, then `kill -USR2 <pid>`, then `closure-context-scan analyze closure-scan-<pid>.heapsnapshot`. (`SIGUSR2` is not available on Windows; use `run --delay` there.)

Tip for servers: send some traffic during the `--delay` window so that request-scoped closures exist when the snapshot is taken.

## Sample output

```
1. "report" — 1.5 MB wasted  [object Array]
   Declared in makeRoute (app.js:5)
   Kept alive by closure (anonymous) (app.js:8:17), which does not use it.
   Only used by: debug (line 7) — function(s) no longer in memory.
```

## Conservative by design

The tool would rather miss a leak than blame healthy code. It draws no conclusion when:
- `eval` or `with` is present;
- the context is retained by something other than a closure (suspended generator or `async` function, a function currently executing, native code);
- the source cannot be parsed.

Variable usage detection is deliberately broad: a name that appears anywhere in the closure counts as used.

## Security note

A heap snapshot is a full dump of your process memory: it can contain secrets (environment variables, tokens, passwords, user data).
- Snapshots taken by `run` are written to the OS temp directory and deleted after analysis, unless you pass `--keep`.
- Do not commit or share `.heapsnapshot` files; add `*.heapsnapshot` to your `.gitignore`.
- Only run the tool against environments and data you are allowed to inspect.

## Limitations

- Only analyzes JavaScript as it is executed. With TypeScript or a bundler, reported lines refer to the compiled code (no source map support yet).
- The `.heapsnapshot` file is loaded fully into memory. A 114 MB heap took about 5 s to analyze; very large heaps need a lot of RAM.
- Only closures that exist at snapshot time are visible.
- V8 internals can change between Node versions (tested on Node 20, 22 and 24).

## Tests

```bash
npm test
```

## License

MIT
