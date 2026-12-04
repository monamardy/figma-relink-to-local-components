// Relink to Local Components
// Swaps instances that point to a library (remote) component
// to the local component with the same name + same variant values.

figma.showUI(__html__, { width: 400, height: 600, themeColors: true });

// ───────────────────────── core logic ─────────────────────────

// An instance is "external" when its main component does NOT live on a page
// of this file: a library / another file (remote), or a local component that
// was deleted (it still exists in memory but has no page).
function onAPage(node) {
  let p = node.parent;
  while (p) { if (p.type === 'PAGE') return true; p = p.parent; }
  return false;
}
let isExternal = (comp) => comp.remote === true || comp.removed === true || !onAPage(comp);

function parseVariantName(name) {
  const out = {};
  String(name).split(',').forEach((part) => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

function variantKey(props) {
  return Object.keys(props)
    .map((k) => k.trim())
    .sort()
    .map((k) => k + '=' + String(props[k] !== undefined ? props[k] : '').trim())
    .join(', ');
}

// "Button :: Size=md, State=Hover"  or  "Icon/Arrow" for a plain component
function keyForComponent(comp) {
  const parent = comp.parent;
  if (parent && parent.type === 'COMPONENT_SET') {
    let props = null;
    try { props = comp.variantProperties; } catch (e) { /* ignore */ }
    if (!props) props = parseVariantName(comp.name);
    // read raw props with original keys trimmed
    const clean = {};
    Object.keys(props).forEach((k) => { clean[k.trim()] = props[k]; });
    return parent.name.trim() + ' :: ' + variantKey(clean);
  }
  return comp.name.trim();
}

async function buildLocalIndex() {
  await figma.loadAllPagesAsync();
  const comps = figma.root.findAllWithCriteria({ types: ['COMPONENT'] });
  const index = new Map();
  for (const c of comps) {
    if (isExternal(c)) continue;
    const k = keyForComponent(c);
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(c);
  }
  return index;
}

async function resolveRoots(scope) {
  // scope: { type: 'selection' | 'page' | 'pages', ids: [...] }
  const roots = [];
  for (const id of scope.ids) {
    const n = await figma.getNodeByIdAsync(id);
    if (!n || n.removed) continue;
    if (n.type === 'PAGE') await n.loadAsync();
    roots.push(n);
  }
  return roots;
}

function collectInstances(roots) {
  const seen = new Set();
  const out = [];
  const add = (n) => { if (!seen.has(n.id)) { seen.add(n.id); out.push(n); } };
  for (const r of roots) {
    if (r.type === 'INSTANCE') add(r);
    if ('findAllWithCriteria' in r) {
      r.findAllWithCriteria({ types: ['INSTANCE'] }).forEach(add);
    }
  }
  return out;
}

function hasAncestor(node, pred) {
  let p = node.parent;
  while (p && p.type !== 'PAGE' && p.type !== 'DOCUMENT') {
    if (pred(p)) return true;
    p = p.parent;
  }
  return false;
}

function pageOf(node) {
  let p = node;
  while (p && p.type !== 'PAGE') p = p.parent;
  return p;
}

async function classify(instances, index, skipIds) {
  const r = { toSwap: [], missing: [], ambiguous: [], selfNest: [], localCount: 0, unreadable: 0 };
  for (const inst of instances) {
    if (inst.removed || (skipIds && skipIds.has(inst.id))) continue;
    let main = null;
    try { main = await inst.getMainComponentAsync(); } catch (e) { main = null; }
    if (!main) { r.unreadable++; continue; }
    if (!isExternal(main)) { r.localCount++; continue; }

    const key = keyForComponent(main);
    const matches = index.get(key) || [];
    if (matches.length === 0) {
      r.missing.push({ inst, key });
    } else if (matches.length > 1) {
      r.ambiguous.push({ inst, key, count: matches.length });
    } else {
      const target = matches[0];
      const targetSet = target.parent && target.parent.type === 'COMPONENT_SET' ? target.parent : null;
      // swapping an instance that sits inside its own target would create a loop
      if (hasAncestor(inst, (a) => a === target || a === targetSet)) {
        r.selfNest.push({ inst, key });
      } else {
        r.toSwap.push({ inst, key, target });
      }
    }
  }
  return r;
}

// group items by key → [{ key, count, ids }]
function group(items) {
  const m = new Map();
  for (const it of items) {
    if (!m.has(it.key)) m.set(it.key, []);
    m.get(it.key).push(it.inst.id);
  }
  return [...m.entries()]
    .map(([key, ids]) => ({ key, count: ids.length, ids }))
    .sort((a, b) => b.count - a.count);
}

async function scan(scope) {
  const index = await buildLocalIndex();
  const roots = await resolveRoots(scope);
  const instances = collectInstances(roots);
  const r = await classify(instances, index);
  return {
    totalInstances: instances.length,
    localCount: r.localCount,
    unreadable: r.unreadable,
    toSwap: group(r.toSwap),
    missing: group(r.missing),
    ambiguous: group(r.ambiguous),
    selfNest: group(r.selfNest),
    toSwapCount: r.toSwap.length,
  };
}

async function apply(scope) {
  figma.commitUndo();
  const index = await buildLocalIndex();
  const failed = [];
  const failedIds = new Set();
  let swapped = 0;

  // several passes: outer instances first, then the nested ones they expose
  for (let pass = 0; pass < 6; pass++) {
    const roots = await resolveRoots(scope);
    const instances = collectInstances(roots);
    const r = await classify(instances, index, failedIds);
    if (r.toSwap.length === 0) break;

    const pending = new Set(r.toSwap.map((x) => x.inst.id));
    let count = 0;
    for (const item of r.toSwap) {
      const inst = item.inst;
      if (inst.removed) continue;
      // nested inside another instance that is about to be swapped → next pass
      if (hasAncestor(inst, (a) => pending.has(a.id))) continue;
      try {
        inst.swapComponent(item.target);
        count++;
      } catch (e) {
        failedIds.add(inst.id);
        failed.push({ key: item.key, inst, error: String(e && e.message ? e.message : e) });
      }
      pending.delete(inst.id);
    }
    swapped += count;
    if (count === 0) break;
  }

  const after = await scan(scope);
  figma.commitUndo();
  return {
    swapped,
    failed: failed.map((f) => ({ key: f.key, id: f.inst.id, error: f.error })),
    after,
  };
}

// ───────────────────────── UI bridge ─────────────────────────

let lastScope = null;

function currentScope(type, pageIds) {
  if (type === 'selection') {
    const sel = figma.currentPage.selection;
    return { type, ids: sel.map((n) => n.id), label: sel.length + ' selected layer(s)' };
  }
  if (type === 'page') {
    return { type, ids: [figma.currentPage.id], label: 'Page: ' + figma.currentPage.name };
  }
  return { type, ids: pageIds || [], label: (pageIds || []).length + ' page(s)' };
}

function sendPages() {
  figma.ui.postMessage({
    type: 'pages',
    pages: figma.root.children.map((p) => ({ id: p.id, name: p.name })),
    currentPageId: figma.currentPage.id,
    selectionCount: figma.currentPage.selection.length,
  });
}

figma.on('selectionchange', () => {
  figma.ui.postMessage({ type: 'selection', count: figma.currentPage.selection.length });
});
figma.on('currentpagechange', sendPages);

figma.ui.onmessage = async (msg) => {
  try {
    if (msg.type === 'ready') {
      sendPages();
    } else if (msg.type === 'scan') {
      const scope = currentScope(msg.scope, msg.pageIds);
      if (!scope.ids.length) {
        figma.ui.postMessage({ type: 'error', message: 'Nothing in scope. Select frames/sections or pick pages.' });
        return;
      }
      lastScope = scope;
      figma.ui.postMessage({ type: 'busy', message: 'Scanning…' });
      const result = await scan(scope);
      figma.ui.postMessage({ type: 'scanResult', scopeLabel: scope.label, result });
    } else if (msg.type === 'apply') {
      if (!lastScope) return;
      figma.ui.postMessage({ type: 'busy', message: 'Swapping…' });
      const result = await apply(lastScope);
      figma.ui.postMessage({ type: 'applyResult', scopeLabel: lastScope.label, result });
      figma.notify('Swapped ' + result.swapped + ' instance(s). Undo with ⌘Z / Ctrl+Z.');
    } else if (msg.type === 'focus') {
      const node = await figma.getNodeByIdAsync(msg.id);
      if (!node || node.removed) { figma.notify('Layer not found (it may have been swapped already).'); return; }
      const page = pageOf(node);
      if (page && page !== figma.currentPage) await figma.setCurrentPageAsync(page);
      figma.currentPage.selection = [node];
      figma.viewport.scrollAndZoomIntoView([node]);
    }
  } catch (e) {
    figma.ui.postMessage({ type: 'error', message: String(e && e.message ? e.message : e) });
  }
};
