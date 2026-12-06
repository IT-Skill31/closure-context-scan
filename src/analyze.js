'use strict';
// Finds variables kept in memory by a V8 closure context
// even though no live closure uses them.

const path = require('path');
const { HeapGraph } = require('./heap');
const src = require('./source');

const SELF_DIR = __dirname;
const SKIP_VAR = /^(\.|this$|new\.target$|\*)/;

function analyze(file, opts = {}) {
  const minSize = opts.minSize ?? 100 * 1024;
  // Lower per-instance threshold: 1000 contexts of 1 KB add up to 1 MB.
  const floor = Math.min(minSize, 1024);
  const g = new HeapGraph(file);
  const retained = g.computeRetainedSizes();

  const isContext = (n) => g.type(n) === 'object' && g.name(n) === 'system / Context';

  // What retains each context?
  const retainers = new Map();
  for (let v = 0; v < g.count; v++) {
    for (const e of g.edgesOf(v)) {
      if (e.type === 'weak' || !isContext(e.to)) continue;
      if (!retainers.has(e.to)) retainers.set(e.to, []);
      retainers.get(e.to).push({ from: v, edge: e });
    }
  }

  // Live closures that can read a context (directly or through the "previous" chain).
  const memo = new Map();
  function usersOf(ctx) {
    if (memo.has(ctx)) return memo.get(ctx);
    const res = { closures: new Set(), opaque: null };
    memo.set(ctx, res);
    for (const { from, edge } of retainers.get(ctx) || []) {
      if (g.type(from) === 'closure' && edge.name === 'context') res.closures.add(from);
      else if (isContext(from) && edge.name === 'previous') {
        const sub = usersOf(from);
        for (const c of sub.closures) res.closures.add(c);
        res.opaque = res.opaque || sub.opaque;
      } else {
        // Suspended generator, running function, native code…: no conclusion.
        res.opaque = res.opaque || `${g.type(from)} ${g.name(from)}`;
      }
    }
    return res;
  }

  function closureInfo(c) {
    const shared = g.edge(c, 'internal', 'shared');
    const script = shared >= 0 ? g.edge(shared, 'internal', 'script') : -1;
    if (script < 0) return null;
    const srcNode = g.edge(script, 'internal', 'source');
    const nameNode = g.edge(script, 'internal', 'name');
    const loc = g.locations.get(c);
    if (srcNode < 0 || !loc || g.type(srcNode) !== 'string') return null;
    const source = g.name(srcNode);
    const scriptName = nameNode >= 0 ? g.name(nameNode).replace(/^file:\/+/, '/') : '(unknown)';
    const info = src.parse(source);
    if (!info) return null;
    const fn = src.functionAt(info, loc.line, loc.column);
    if (!fn) return null;
    return { closure: c, scriptName, loc, info, fn, name: g.name(c) || src.fnName(info, fn), used: src.usedNames(fn) };
  }
  const closureCache = new Map();
  const getClosure = (c) => {
    if (!closureCache.has(c)) closureCache.set(c, closureInfo(c));
    return closureCache.get(c);
  };

  const findings = [];
  let contextsScanned = 0;
  for (const ctx of retainers.keys()) {
    const vars = [...g.edgesOf(ctx)].filter((e) => e.type === 'context' && !SKIP_VAR.test(e.name));
    if (!vars.length) continue;
    // Pre-filter: nothing large in this context -> skip analysis.
    if (!vars.some((v) => retained[v.to] >= floor)) continue;

    const users = usersOf(ctx);
    if (users.opaque || users.closures.size === 0) continue;
    const infos = [...users.closures].map(getClosure);
    if (infos.some((i) => !i || i.used.dynamic)) continue; // unparsable source or eval/with
    if (infos.some((i) => i.scriptName.startsWith('node:') || i.scriptName.startsWith(SELF_DIR))) continue;
    if (opts.ignore && infos.every((i) => opts.ignore.test(i.scriptName))) continue;
    contextsScanned++;

    for (const v of vars) {
      const size = retained[v.to];
      if (size < floor) continue;
      // If the value is reachable through another path, the context is not to blame.
      if (!g.dominates(ctx, v.to)) continue;
      if (infos.some((i) => i.used.names.has(v.name))) continue;
      const ref = infos[0];
      const why = src.explain(ref.info, ref.fn, v.name);
      findings.push({
        node: v.to,
        variable: v.name,
        retainedSize: size,
        valueType: `${g.type(v.to)} ${g.name(v.to)}`.trim(),
        file: ref.scriptName,
        declaredIn: why ? why.declaredIn : null,
        declaredLine: why ? why.declaredLine : null,
        variableLine: why ? why.variableLine : null,
        variableColumn: why ? why.variableColumn : null,
        deadUsers: why ? why.usedBy : [],
        aliveClosures: infos.slice(0, 5).map((i) => ({
          name: i.name || '(anonymous)',
          file: i.scriptName,
          line: i.loc.line + 1,
          column: i.loc.column + 1,
        })),
        aliveCount: infos.length,
      });
    }
  }

  // No double counting: a value already retained by another reported value
  // (chained leak) is not counted twice.
  const flagged = new Set(findings.map((f) => f.node));
  for (const f of findings) {
    let v = f.node, guard = 0;
    while (v !== 0 && v !== -1 && guard++ < 1e6) {
      v = g.idom[v];
      if (flagged.has(v)) { f.retainedSize = 0; break; }
    }
  }
  // A function called N times creates N contexts: group them.
  const groups = new Map();
  for (const f of findings) {
    const a = f.aliveClosures[0];
    const key = `${f.file}|${f.declaredLine}|${a.line}:${a.column}|${f.variable}`;
    const g0 = groups.get(key);
    if (g0) { g0.retainedSize += f.retainedSize; g0.instances++; }
    else { const { node, ...rest } = f; groups.set(key, { ...rest, instances: 1 }); }
  }
  const grouped = [...groups.values()].filter((f) => f.retainedSize >= minSize).sort((a, b) => b.retainedSize - a.retainedSize);
  const totalHeap = retained[0];
  return { file: path.resolve(file), totalHeap, contextsScanned, findings: grouped };
}

module.exports = { analyze };
