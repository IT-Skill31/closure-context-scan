'use strict';
// Static analysis: which variables a function actually uses,
// and which (often dead) functions use a given variable.

const acorn = require('acorn');

const FN = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const cache = new Map();

function parse(source) {
  if (cache.has(source)) return cache.get(source);
  const opts = { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowHashBang: true, allowAwaitOutsideFunction: true };
  let ast = null;
  for (const sourceType of ['module', 'script']) {
    try { ast = acorn.parse(source, { ...opts, sourceType }); break; } catch { /* try next */ }
  }
  let info = null;
  if (ast) {
    const parents = new Map();
    const fns = [];
    (function walk(node, parent) {
      parents.set(node, parent);
      if (FN.has(node.type)) fns.push(node);
      for (const key of Object.keys(node)) {
        if (key === 'type' || key === 'start' || key === 'end') continue;
        const v = node[key];
        if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c, node); }
        else if (v && typeof v.type === 'string') walk(v, node);
      }
    })(ast, null);
    const lineStarts = [0];
    for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) lineStarts.push(i + 1);
    info = { ast, parents, fns, lineStarts, source };
  }
  cache.set(source, info);
  return info;
}

function lineOf(info, offset) {
  let lo = 0, hi = info.lineStarts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (info.lineStarts[mid] <= offset) lo = mid; else hi = mid - 1; }
  return lo + 1;
}

// Innermost function containing the position (0-based line/column).
function functionAt(info, line, column) {
  const offset = (info.lineStarts[line] ?? 0) + column;
  let best = null;
  for (const fn of info.fns) {
    if (fn.start <= offset && offset < fn.end && (!best || fn.end - fn.start < best.end - best.start)) best = fn;
  }
  return best;
}

function children(node, cb) {
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    const v = node[key];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') cb(c, key, node); }
    else if (v && typeof v.type === 'string') cb(v, key, node);
  }
}

// Names read inside a function (nested functions included).
// Deliberate over-approximation: better to miss a leak than to blame wrongly.
function usedNames(fnNode) {
  const names = new Set();
  let dynamic = false;
  (function walk(node) {
    if (node.type === 'Identifier') names.add(node.name);
    if (node.type === 'WithStatement') dynamic = true;
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'eval') dynamic = true;
    children(node, (c, key, parent) => {
      if (!parent.computed && key === 'property' && parent.type === 'MemberExpression') return;
      if (!parent.computed && key === 'key' && !parent.shorthand &&
          (parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition')) return;
      walk(c);
    });
  })(fnNode);
  return { names, dynamic };
}

// Node declaring `name` directly in a function's scope (nested functions excluded), or null.
function declares(scopeNode, name) {
  if (FN.has(scopeNode.type)) {
    const param = scopeNode.params.find((p) => patternHas(p, name));
    if (param) return param;
  }
  let found = null;
  const body = FN.has(scopeNode.type) ? scopeNode.body : scopeNode;
  (function walk(node) {
    if (found) return;
    if (node.type === 'VariableDeclarator' && patternHas(node.id, name)) { found = node; return; }
    if ((node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') && node.id && node.id.name === name) { found = node; return; }
    if (node.type === 'CatchClause' && node.param && patternHas(node.param, name)) { found = node.param; return; }
    if (FN.has(node.type)) return;
    children(node, walk);
  })(body);
  return found;
}

function patternHas(p, name) {
  if (!p) return false;
  switch (p.type) {
    case 'Identifier': return p.name === name;
    case 'ObjectPattern': return p.properties.some((pr) => patternHas(pr.type === 'RestElement' ? pr.argument : pr.value, name));
    case 'ArrayPattern': return p.elements.some((el) => patternHas(el, name));
    case 'RestElement': return patternHas(p.argument, name);
    case 'AssignmentPattern': return patternHas(p.left, name);
    default: return false;
  }
}

// Where the variable is declared, and which functions use it.
function explain(info, fromFn, name) {
  let scope = info.parents.get(fromFn);
  while (scope && !(FN.has(scope.type) || scope.type === 'Program')) scope = info.parents.get(scope);
  let decl = null;
  while (scope && !(decl = declares(scope, name))) {
    scope = info.parents.get(scope);
    while (scope && !(FN.has(scope.type) || scope.type === 'Program')) scope = info.parents.get(scope);
  }
  if (!scope) return null;
  const users = [];
  for (const fn of info.fns) {
    if (fn === scope || fn.start < scope.start || fn.end > scope.end) continue;
    // Only keep functions that read the variable in their own body.
    if (!directlyUses(fn, name)) continue;
    users.push({ name: fnName(info, fn), line: lineOf(info, fn.start) });
  }
  return {
    declaredIn: scope.type === 'Program' ? '(module)' : fnName(info, scope),
    declaredLine: scope.type === 'Program' ? 1 : lineOf(info, scope.start),
    variableLine: lineOf(info, decl.start),
    variableColumn: decl.start - info.lineStarts[lineOf(info, decl.start) - 1] + 1,
    usedBy: users,
  };
}

function directlyUses(fn, name) {
  let hit = false;
  (function walk(node) {
    if (hit) return;
    if (node !== fn && FN.has(node.type)) return;
    if (node.type === 'Identifier' && node.name === name) { hit = true; return; }
    children(node, (c, key, parent) => {
      if (!parent.computed && key === 'property' && parent.type === 'MemberExpression') return;
      if (!parent.computed && key === 'key' && !parent.shorthand && parent.type === 'Property') return;
      walk(c);
    });
  })(fn);
  return hit;
}

function fnName(info, fn) {
  if (fn.id) return fn.id.name;
  const p = info.parents.get(fn);
  if (p && p.type === 'VariableDeclarator' && p.id.type === 'Identifier') return p.id.name;
  if (p && (p.type === 'Property' || p.type === 'MethodDefinition') && p.key.type === 'Identifier') return p.key.name;
  if (p && p.type === 'AssignmentExpression' && p.left.type === 'MemberExpression' && p.left.property.type === 'Identifier') return p.left.property.name;
  return '(anonymous)';
}

module.exports = { parse, functionAt, usedNames, explain, fnName, lineOf };
