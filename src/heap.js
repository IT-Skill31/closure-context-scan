'use strict';
// Reads a V8 heap snapshot (.heapsnapshot) and computes retained sizes.

const fs = require('fs');

class HeapGraph {
  constructor(file) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const meta = raw.snapshot.meta;
    this.strings = raw.strings;
    this.nodes = raw.nodes;
    this.edges = raw.edges;
    this.nf = meta.node_fields.length;
    this.ef = meta.edge_fields.length;
    this.nodeTypes = meta.node_types[0];
    this.edgeTypes = meta.edge_types[0];
    this.count = this.nodes.length / this.nf;

    const f = meta.node_fields;
    this.oType = f.indexOf('type');
    this.oName = f.indexOf('name');
    this.oSize = f.indexOf('self_size');
    this.oEdgeCount = f.indexOf('edge_count');
    const e = meta.edge_fields;
    this.oEType = e.indexOf('type');
    this.oEName = e.indexOf('name_or_index');
    this.oETo = e.indexOf('to_node');

    // Index of the first edge of each node.
    this.firstEdge = new Uint32Array(this.count + 1);
    let acc = 0;
    for (let i = 0; i < this.count; i++) {
      this.firstEdge[i] = acc;
      acc += this.nodes[i * this.nf + this.oEdgeCount];
    }
    this.firstEdge[this.count] = acc;

    // Function locations (closure -> line/column, 0-based).
    this.locations = new Map();
    const lf = meta.location_fields || [];
    const L = raw.locations || [];
    const step = lf.length || 4;
    for (let k = 0; k < L.length; k += step) {
      this.locations.set(L[k] / this.nf, { line: L[k + 2], column: L[k + 3] });
    }
    this.weak = this.edgeTypes.indexOf('weak');
  }

  type(n) { return this.nodeTypes[this.nodes[n * this.nf + this.oType]]; }
  name(n) { return this.strings[this.nodes[n * this.nf + this.oName]]; }
  selfSize(n) { return this.nodes[n * this.nf + this.oSize]; }

  *edgesOf(n) {
    for (let k = this.firstEdge[n]; k < this.firstEdge[n + 1]; k++) {
      const o = k * this.ef;
      const t = this.edgeTypes[this.edges[o + this.oEType]];
      const raw = this.edges[o + this.oEName];
      yield {
        type: t,
        name: t === 'element' || t === 'hidden' ? raw : this.strings[raw],
        to: this.edges[o + this.oETo] / this.nf,
      };
    }
  }

  // True if "dom" lies on every path from the root to "n".
  dominates(dom, n) {
    let v = n, guard = 0;
    while (v !== 0 && v !== -1 && guard++ < 1e6) {
      v = this.idom[v];
      if (v === dom) return true;
    }
    return dom === 0;
  }

  edge(n, type, name) {
    for (const e of this.edgesOf(n)) if (e.type === type && e.name === name) return e.to;
    return -1;
  }

  // Dominator tree (Cooper-Harvey-Kennedy), weak edges ignored.
  computeRetainedSizes() {
    const n = this.count;
    const { edges, ef, oEType, oETo, nf, weak } = this;
    const strong = (k) => edges[k * ef + oEType] !== weak;
    const target = (k) => edges[k * ef + oETo] / nf;

    // Iterative depth-first traversal from the root (node 0) -> post-order.
    const post = new Int32Array(n).fill(-1);
    const order = new Uint32Array(n);
    let visited = 0;
    const seen = new Uint8Array(n);
    const stackNode = new Uint32Array(n);
    const stackEdge = new Uint32Array(n);
    let sp = 0;
    stackNode[0] = 0; stackEdge[0] = this.firstEdge[0]; seen[0] = 1;
    while (sp >= 0) {
      const v = stackNode[sp];
      let k = stackEdge[sp];
      const end = this.firstEdge[v + 1];
      let pushed = false;
      while (k < end) {
        if (strong(k)) {
          const w = target(k);
          if (!seen[w]) {
            seen[w] = 1;
            stackEdge[sp] = k + 1;
            sp++;
            stackNode[sp] = w; stackEdge[sp] = this.firstEdge[w];
            pushed = true;
            break;
          }
        }
        k++;
      }
      if (!pushed) {
        post[v] = visited; order[visited++] = v; sp--;
      }
    }

    // Predecessors (compact layout).
    const predCount = new Uint32Array(n + 1);
    for (let v = 0; v < n; v++) {
      if (!seen[v]) continue;
      for (let k = this.firstEdge[v]; k < this.firstEdge[v + 1]; k++) if (strong(k)) predCount[target(k) + 1]++;
    }
    for (let i = 1; i <= n; i++) predCount[i] += predCount[i - 1];
    const preds = new Uint32Array(predCount[n]);
    const fill = predCount.slice(0, n);
    for (let v = 0; v < n; v++) {
      if (!seen[v]) continue;
      for (let k = this.firstEdge[v]; k < this.firstEdge[v + 1]; k++) if (strong(k)) preds[fill[target(k)]++] = v;
    }

    const UNDEF = -1;
    const idom = new Int32Array(n).fill(UNDEF);
    idom[0] = 0;
    const intersect = (a, b) => {
      while (a !== b) {
        while (post[a] < post[b]) a = idom[a];
        while (post[b] < post[a]) b = idom[b];
      }
      return a;
    };
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = visited - 1; i >= 0; i--) {
        const v = order[i];
        if (v === 0) continue;
        let nd = UNDEF;
        for (let p = predCount[v]; p < predCount[v + 1]; p++) {
          const u = preds[p];
          if (idom[u] === UNDEF) continue;
          nd = nd === UNDEF ? u : intersect(u, nd);
        }
        if (nd !== UNDEF && idom[v] !== nd) { idom[v] = nd; changed = true; }
      }
    }

    const retained = new Float64Array(n);
    for (let i = 0; i < visited; i++) retained[order[i]] = this.selfSize(order[i]);
    for (let i = 0; i < visited; i++) {
      const v = order[i];
      if (v !== 0 && idom[v] !== UNDEF) retained[idom[v]] += retained[v];
    }
    this.retained = retained;
    this.idom = idom;
    return retained;
  }
}

module.exports = { HeapGraph };
