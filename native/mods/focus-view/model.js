// Pure native layout JSON. No host state or source-tab mutation.
export const MOD = 'focus-view';
export const ROOT = 'herdr-focus-root';
export const MAX_CELLS = 16;
export const PANEL_RADIUS = 4;
export const ACTIVE_BORDER = Object.freeze({ width: 2, color: '#a68b55' });
let sequence = 0;
const clone = value => JSON.parse(JSON.stringify(value));
const uid = kind => `fv-${kind}-${Date.now().toString(36)}-${sequence++}`;
const border = () => ({ width: 1, color: 'border' });
const sizing = ['size', 'min', 'max'];
// Compact fold constraints are presentation only; slot edits use saved sizing.
function authoredSize(node) { return isFolded(node) ? cellHeader(node).content.props.folded : node; }
function transferSize(from, to) {
  const destination = to;
  from = authoredSize(from);
  to = authoredSize(to);
  const values = Object.fromEntries(sizing.filter(key => Object.hasOwn(from, key)).map(key => [key, clone(from[key])]));
  for (const key of sizing) delete to[key];
  Object.assign(to, values);
  return destination;
}
function neutralSize(node) {
  const target = authoredSize(node);
  for (const key of sizing) delete target[key];
  target.size = { weight: 1 };
  return node;
}
function normalizeSelection(value) {
  if (value === null) return null;
  if (!value || typeof value.terminal !== 'string' || !value.terminal.trim()) throw new Error('Selection requires a terminal address');
  for (const key of ['tabName', 'spaceName']) if (typeof value[key] !== 'string') throw new Error(`Selection requires ${key}`);
  for (const key of ['tabId', 'machine']) if (value[key] !== null && typeof value[key] !== 'string') throw new Error(`Selection requires ${key} (string or null)`);
  const { terminal, tabId, tabName, spaceName, machine } = value;
  return { terminal, tabId, tabName, spaceName, machine };
}
const group = (type, children, id = uid('split')) => ({ id, type, resizable: true, divider: border(), children });
export function newCell(value = null) {
  const chosen = normalizeSelection(value);
  const id = uid('cell');
  return {
    id, type: 'column', resizable: false, radius: PANEL_RADIUS, border: { width: ACTIVE_BORDER.width, color: 'border' }, focus: { border: { ...ACTIVE_BORDER } },
    children: [
      { id: `${id}-body`, type: 'block', content: chosen ? { terminal: chosen.terminal } : { mod: MOD, props: { role: 'empty', cell: id } } },
      { id: `${id}-header`, type: 'block', size: { px: 22 }, content: { mod: MOD, props: { role: 'cell', cell: id, selection: chosen } } },
    ],
  };
}
function isCell(node) { return node?.type === 'column' && node.id?.startsWith('fv-cell-'); }
export function cells(layout) {
  const result = [];
  function walk(node) {
    if (isCell(node)) result.push(node);
    else for (const child of node?.children || []) walk(child);
  }
  walk(layout);
  return result;
}
export function findCell(layout, id) { return cells(layout).find(cell => cell.id === id); }
function cellHeader(cell) {
  return cell?.children?.find(child => child.type === 'block' && child.content?.mod === MOD &&
    child.content?.props?.role === 'cell' && child.content.props.cell === cell.id);
}
export function selection(cell) { return cellHeader(cell)?.content.props.selection ?? null; }
// Legacy cells are a single implicit tab; only tab operations persist tab metadata.
export function panelTabs(cell) { return cellHeader(cell)?.content.props.tabs ?? [selection(cell)]; }
export function activeTab(cell) { return cellHeader(cell)?.content.props.activeTab ?? 0; }
// The picker may replace its current tab, but inactive tabs remain reserved.
export function usedTerminals(layout, replacingCellId) {
  return new Set(cells(layout).flatMap(cell => panelTabs(cell).filter((value, index) =>
    value && !(cell.id === replacingCellId && index === activeTab(cell))).map(value => value.terminal)));
}
function validateTabs(props, fail) {
  const hasTabs = Object.hasOwn(props, 'tabs');
  if (hasTabs !== Object.hasOwn(props, 'activeTab')) fail('tabs and activeTab must appear together');
  if (!hasTabs) return [normalizeSelection(props.selection)];
  if (!Array.isArray(props.tabs) || !props.tabs.length) fail('tabs must be a nonempty array');
  if (!Number.isInteger(props.activeTab) || props.activeTab < 0 || props.activeTab >= props.tabs.length) fail('invalid activeTab index');
  const values = Array.from(props.tabs, normalizeSelection);
  if (JSON.stringify(normalizeSelection(props.selection)) !== JSON.stringify(values[props.activeTab])) fail('selection does not match active tab');
  return values;
}
function setActiveSelection(cell, value) {
  const props = cellHeader(cell).content.props;
  props.selection = value;
  if (Object.hasOwn(props, 'tabs')) props.tabs[props.activeTab] = value;
  cell.children[0].content = value ? { terminal: value.terminal } : { mod: MOD, props: { role: 'empty', cell: cell.id } };
}
function dimensions(columns, rows) {
  if (![columns, rows].every(n => Number.isInteger(n) && n >= 1 && n <= 4)) throw new Error('Grid columns and rows must be integers from 1 to 4');
}
function boardGrid(columns, rows, entries) {
  return group('column', Array.from({ length: rows }, (_, row) => group('row', entries.slice(row * columns, (row + 1) * columns))), 'fv-board');
}
export function createLayout(columns = 2, rows = 2, selections = []) {
  dimensions(columns, rows);
  if (!Array.isArray(selections) || selections.length > columns * rows) throw new Error('Selections exceed grid capacity');
  const entries = Array.from({ length: columns * rows }, (_, i) => newCell(selections[i] ?? null));
  const layout = {
    id: ROOT, type: 'column', title: 'Focus view', resizable: false,
    children: [
      { id: 'fv-toolbar', type: 'block', size: { px: 4 }, content: { mod: MOD, props: { role: 'toolbar' } } },
      boardGrid(columns, rows, entries),
    ],
  };
  assertFocus(layout);
  return layout;
}
export function assertFocus(layout) {
  const fail = message => { throw new Error(`Invalid focus layout: ${message}`); };
  if (!layout || layout.id !== ROOT || layout.title !== 'Focus view' || layout.type !== 'column' || Object.hasOwn(layout, 'titlebar')) fail('expected Focus view root and native titlebar');
  if (layout.children?.length !== 2 || layout.children[0]?.id !== 'fv-toolbar' || layout.children[0]?.type !== 'block' || layout.children[0]?.content?.mod !== MOD || layout.children[0]?.content?.props?.role !== 'toolbar' || layout.children[1]?.id !== 'fv-board') fail('expected toolbar followed by fv-board');
  const ids = new Set();
  const seen = new Set();
  let count = 0;
  function walk(node, inCell = false) {
    if (!node || typeof node.id !== 'string' || !node.id || ids.has(node.id)) fail('node IDs must be unique');
    ids.add(node.id);
    if (node.size && !(Object.keys(node.size).length === 1 && ['px', 'weight'].some(key => Number.isFinite(node.size[key]) && node.size[key] > 0))) fail('invalid node size');
    for (const key of ['min', 'max']) if (node[key] !== undefined && (!Number.isFinite(node[key]) || node[key] < 0)) fail(`invalid ${key}`);
    if (node.min !== undefined && node.max !== undefined && node.min > node.max) fail('min exceeds max');
    if (isCell(node)) {
      if (inCell || node.children?.length !== 2) fail('malformed cell');
      count++;
      const [body, header] = node.children;
      if (header.type !== 'block' || !(header.size?.px === 22 || (isFolded(node) && !Object.hasOwn(header, 'size'))) || header.content?.mod !== MOD || header.content?.props?.role !== 'cell' || header.content.props.cell !== node.id || !Object.hasOwn(header.content.props, 'selection')) fail('malformed cell header');
      if (Object.hasOwn(header.content.props, 'name') && (typeof header.content.props.name !== 'string' || !header.content.props.name.trim() || header.content.props.name !== header.content.props.name.trim())) fail('invalid cell name');
      for (const tab of validateTabs(header.content.props, fail)) {
        if (!tab) continue;
        if (seen.has(tab.terminal)) fail(`duplicate terminal ${tab.terminal}; a terminal can appear only once`);
        seen.add(tab.terminal);
      }
      const value = normalizeSelection(header.content.props.selection);
      if (value) {
        if (body.content?.terminal !== value.terminal || Object.keys(body.content).length !== 1) fail('terminal body does not match header selection');
      } else if (body.content?.mod !== MOD || body.content?.props?.role !== 'empty' || body.content?.props?.cell !== node.id) fail('malformed empty body');
      if (body.type !== 'block') fail('malformed cell body');
    }
    if (['row', 'column'].includes(node.type)) {
      if (node.resizable !== (!isCell(node) && node.id !== ROOT) || !Array.isArray(node.children) || !node.children.length) fail('splits must be resizable; toolbar and cell headers must be fixed');
      for (const child of node.children) walk(child, inCell || isCell(node));
    } else if (node.type !== 'block' || !node.content || node.children) fail('unsupported node');
    else if (!inCell && node.id !== 'fv-toolbar') fail('unexpected block outside a cell');
  }
  walk(layout);
  if (count < 1 || count > MAX_CELLS) fail(`expected 1–${MAX_CELLS} cells`);
  return layout;
}
// Native remove_slot() deliberately leaves authored containers intact when a
// terminal ends. Repair only our own recognizable cells, then validate strictly.
// This also moves legacy top headers below the body and upgrades the older
// resizable-header format without rebuilding split sizes or changing cell IDs.
export function normalizeLayout(layout) {
  // Validate authored tab data before JSON cloning can turn holes/undefined into null.
  for (const cell of cells(layout)) {
    const props = cellHeader(cell)?.content.props;
    if (props && (Object.hasOwn(props, 'tabs') || Object.hasOwn(props, 'activeTab'))) {
      validateTabs(props, message => { throw new Error(`Invalid focus layout: ${message}`); });
    }
  }
  const result = clone(layout);
  if (!result || result.id !== ROOT || result.title !== 'Focus view' || result.type !== 'column') {
    assertFocus(result);
  }
  if (result.resizable === true || result.resizable === undefined) result.resizable = false;
  for (const cell of cells(result)) {
    const header = cellHeader(cell);
    const owned = header?.type === 'block' && header.content?.mod === MOD &&
      header.content?.props?.role === 'cell' && header.content.props.cell === cell.id &&
      Object.hasOwn(header.content.props, 'selection');
    if (!owned) continue;
    cell.radius = PANEL_RADIUS;
    // Reserve the focus border's space even when inactive; terminals must not resize on focus.
    cell.border = { width: ACTIVE_BORDER.width, color: 'border' };
    cell.focus = { ...cell.focus, border: { ...ACTIVE_BORDER } };
    const legacy = cell.resizable === true || cell.resizable === undefined;
    if (legacy) {
      cell.resizable = false;
      if (Number.isFinite(header.size?.px) && header.size.px > 0) header.size = { px: 22 };
    }
    if ([28, 36].includes(header.size?.px)) header.size = { px: 22 };
    if (cell.children.length === 1) {
      validateTabs(header.content.props, message => { throw new Error(`Invalid focus layout: ${message}`); });
      const props = header.content.props;
      if (props.tabs?.length > 1) {
        props.tabs.splice(props.activeTab, 1);
        props.activeTab = Math.max(0, props.activeTab - 1);
        props.selection = props.tabs[props.activeTab];
      } else {
        props.selection = null;
        if (props.tabs) props.tabs[0] = null;
      }
      cell.children.unshift({ id: `${cell.id}-body`, type: 'block', content: props.selection
        ? { terminal: props.selection.terminal }
        : { mod: MOD, props: { role: 'empty', cell: cell.id } } });
    } else if (cell.children.length === 2 && cell.children[0] === header) {
      cell.children.reverse();
    }
  }
  return finish(result);
}
// Migration only: restore boards hidden by the pre-overlay zoom implementation.
export function restorePanelVisibility(layout, visibility) {
  const result = normalizeLayout(layout);
  const saved = new Map(visibility.map(item => [item.id, item]));
  function walk(node) {
    const item = saved.get(node.id);
    if (item) {
      if (Object.hasOwn(item, 'hidden')) node.hidden = item.hidden;
      else delete node.hidden;
    }
    for (const child of node.children || []) walk(child);
  }
  walk(result.children[1]);
  return result;
}
// Project the authored split tree into board coordinates, including empty cells.
export function directionalCell(layout, id, direction, live) {
  return directionalTarget(layout, id, direction, box => !box.terminal || live.has(box.terminal))?.id ?? null;
}
// Retained for callers that explicitly want terminal-only navigation.
export function directionalTerminal(layout, terminal, direction, live) {
  const id = cells(layout).find(cell => selection(cell)?.terminal === terminal)?.id;
  return directionalTarget(layout, id, direction, box => box.terminal && live.has(box.terminal))?.terminal ?? null;
}
function directionalTarget(layout, id, direction, eligible) {
  const axis = { left: 0, right: 0, up: 1, down: 1 }[direction];
  if (axis === undefined) return null;
  const boxes = cellBoxes(layout);
  const from = boxes.find(box => box.id === id);
  if (!from) return null;
  const sign = direction === 'left' || direction === 'up' ? -1 : 1;
  const center = box => axis === 0 ? box.x + box.width / 2 : box.y + box.height / 2;
  const cross = box => axis === 0 ? [box.y, box.y + box.height] : [box.x, box.x + box.width];
  const [start, end] = cross(from);
  const candidates = boxes.filter(box => box !== from && eligible(box) && sign * (center(box) - center(from)) > 1e-9)
    .map(box => {
      const [a, b] = cross(box);
      return { box, aligned: Math.min(end, b) - Math.max(start, a) > 1e-9,
        distance: Math.abs(center(box) - center(from)), cross: Math.abs((a + b - start - end) / 2) };
    });
  candidates.sort((a, b) => Number(b.aligned) - Number(a.aligned) || a.distance - b.distance || a.cross - b.cross);
  return candidates[0]?.box ?? null;
}

// Approximate horizontal position from split weights; no screen measurements needed.
export function titleSide(layout, id) {
  const box = cellBoxes(layout).find(box => box.id === id);
  return box && box.x + box.width / 2 > 0.5 + 1e-9 ? 'left' : 'right';
}
function cellBoxes(layout) {
  const result = normalizeLayout(layout);
  const boxes = [];
  function walk(node, x, y, width, height) {
    if (node.hidden) return;
    if (isCell(node)) {
      boxes.push({ id: node.id, terminal: selection(node)?.terminal, x, y, width, height });
      return;
    }
    const children = (node.children || []).filter(child => !child.hidden);
    // A compact pixel strip must not count as 26 weight units. Without screen
    // measurements, retain the authored geometry for predictable navigation.
    const extent = child => {
      const size = authoredSize(child).size;
      return size?.weight ?? size?.px ?? 1;
    };
    const total = children.reduce((sum, child) => sum + extent(child), 0);
    let offset = 0;
    for (const child of children) {
      const share = extent(child) / total;
      if (node.type === 'row') walk(child, x + width * offset, y, width * share, height);
      else walk(child, x, y + height * offset, width, height * share);
      offset += share;
    }
  }
  walk(result.children[1], 0, 0, 1, 1);
  return boxes;
}
function editable(layout, id) {
  const result = normalizeLayout(layout);
  if (id !== undefined && !findCell(result, id)) throw new Error(`Focus cell not found: ${id}`);
  return result;
}
function replace(node, id, replacement) {
  node.children = node.children.map(child => child.id === id ? replacement : (child.children && replace(child, id, replacement), child));
}
// Reapply presentation after normalization and structural changes. In particular,
// collapsing a split may give a folded survivor a different authored slot size.
function finish(layout) {
  function reapply(node, parent) {
    if (isCell(node)) {
      if (!isFolded(node)) return;
      const header = cellHeader(node);
      header.content.props.folded.axis = parent.type;
      for (const key of sizing) delete node[key];
      node.size = { px: 26 }; node.min = 26; node.max = 26;
      node.children[0].hidden = true;
      if (parent.type === 'row') delete header.size;
      else header.size = { px: 22 };
      return;
    }
    for (const child of node.children || []) reapply(child, node);
  }
  reapply(layout);
  assertFocus(layout);
  return layout;
}
// Move whole cells, but keep sizing constraints attached to their layout slots.
export function moveCell(layout, id, direction) {
  const result = editable(layout, id);
  const target = directionalTarget(result, id, direction, () => true);
  if (!target) return result;
  return swapCells(result, id, target.id);
}
function editablePair(layout, sourceId, targetId) {
  const result = editable(layout);
  for (const id of [sourceId, targetId]) {
    if (!findCell(result, id)) throw new Error(`Focus cell not found: ${id}`);
  }
  return result;
}
// Arbitrary overview swaps retain authored constraints at each original slot.
export function swapCells(layout, sourceId, targetId) {
  const result = editablePair(layout, sourceId, targetId);
  if (sourceId === targetId) return finish(result);
  const from = findCell(result, sourceId);
  const to = findCell(result, targetId);
  const slot = {};
  transferSize(from, slot);
  transferSize(to, from);
  transferSize(slot, to);
  function swap(node) {
    node.children = node.children.map(child => child === from ? to : child === to ? from : child);
    for (const child of node.children) if (!isCell(child) && child.children) swap(child);
  }
  swap(result);
  return finish(result);
}
export function assignCell(layout, id, value) {
  const result = editable(layout, id);
  const cell = findCell(result, id);
  const chosen = normalizeSelection(value);
  setActiveSelection(cell, chosen);
  return finish(result);
}
// FIFO attention episodes on this board, including inactive panel tabs.
// A served blocked episode stays consumed until the agent changes state.
export function attentionQueue(layout, agents, served = {}) {
  const locations = new Map();
  for (const cell of cells(layout)) panelTabs(cell).forEach((tab, index) => {
    if (tab?.terminal && !locations.has(tab.terminal)) locations.set(tab.terminal, { cell: cell.id, index });
  });
  return agents.filter(agent => locations.has(agent.address) && ["done", "blocked"].includes(agent.status))
    .map(agent => ({ terminal: agent.address, ...locations.get(agent.address),
      token: JSON.stringify([agent.status, agent.since ?? agent.seq ?? null]), since: agent.since ?? 0 }))
    .filter(item => served[item.terminal] !== item.token)
    .sort((a, b) => a.since - b.since || a.terminal.localeCompare(b.terminal));
}

export function addTab(layout, id, value = null) {
  const result = editable(layout, id);
  const cell = findCell(result, id);
  const props = cellHeader(cell).content.props;
  props.tabs = [...panelTabs(cell), normalizeSelection(value)];
  props.activeTab = props.tabs.length - 1;
  setActiveSelection(cell, props.tabs[props.activeTab]);
  return finish(result);
}
export function switchTab(layout, id, delta) {
  if (!Number.isSafeInteger(delta)) throw new Error('Tab delta must be an integer');
  const result = editable(layout, id);
  const cell = findCell(result, id);
  const props = cellHeader(cell).content.props;
  const tabs = panelTabs(cell);
  // Switching a legacy single tab does not require migrating its metadata.
  if (Object.hasOwn(props, 'tabs')) props.activeTab = ((props.activeTab + delta % tabs.length) % tabs.length + tabs.length) % tabs.length;
  setActiveSelection(cell, tabs[activeTab(cell)]);
  return finish(result);
}
export function moveTab(layout, id, delta) {
  if (!Number.isSafeInteger(delta)) throw new Error('Tab delta must be an integer');
  const result = editable(layout, id);
  const cell = findCell(result, id);
  const props = cellHeader(cell).content.props;
  const tabs = panelTabs(cell);
  if (tabs.length > 1) {
    const from = activeTab(cell);
    const to = ((from + delta % tabs.length) % tabs.length + tabs.length) % tabs.length;
    const [tab] = props.tabs.splice(from, 1);
    props.tabs.splice(to, 0, tab);
    props.activeTab = to;
    setActiveSelection(cell, tab);
  }
  return finish(result);
}
// Transfer atomically so terminal uniqueness is validated only after removal.
export function moveTabToCell(layout, id, destinationId) {
  const result = editable(layout, id);
  const source = findCell(result, id);
  const destination = findCell(result, destinationId);
  if (!destination) throw new Error('Destination cell not found');
  if (id === destinationId) return finish(result);
  const tab = panelTabs(source)[activeTab(source)];
  const sourceProps = cellHeader(source).content.props;
  if (panelTabs(source).length === 1) setActiveSelection(source, null);
  else {
    sourceProps.tabs.splice(activeTab(source), 1);
    sourceProps.activeTab = Math.max(0, sourceProps.activeTab - 1);
    setActiveSelection(source, sourceProps.tabs[sourceProps.activeTab]);
  }
  const props = cellHeader(destination).content.props;
  props.tabs = [...panelTabs(destination), tab];
  props.activeTab = props.tabs.length - 1;
  setActiveSelection(destination, tab);
  return finish(result);
}
export function removeTab(layout, id) {
  const result = editable(layout, id);
  const cell = findCell(result, id);
  const props = cellHeader(cell).content.props;
  if (panelTabs(cell).length === 1) setActiveSelection(cell, null);
  else {
    props.tabs.splice(props.activeTab, 1);
    props.activeTab = Math.max(0, props.activeTab - 1);
    setActiveSelection(cell, props.tabs[props.activeTab]);
  }
  return finish(result);
}
// Names belong only to this focus cell, never to its source tab or terminal.
export function renameCell(layout, id, name) {
  const result = editable(layout, id);
  if (typeof name !== 'string') throw new Error('Cell name must be a string');
  const props = cellHeader(findCell(result, id)).content.props;
  const trimmed = name.trim();
  if (trimmed) props.name = trimmed;
  else delete props.name;
  return finish(result);
}
// Keep the authored size and terminal assignment while only the name bar is visible.
export function isFolded(cell) { return Boolean(cellHeader(cell)?.content.props.folded); }
export function foldAxis(cell) { return cellHeader(cell)?.content.props.folded?.axis ?? null; }
export function toggleFoldCell(layout, id) {
  const result = editable(layout, id);
  const cell = findCell(result, id);
  const header = cellHeader(cell);
  const props = header.content.props;
  if (props.folded) {
    const saved = props.folded;
    delete props.folded;
    transferSize(saved, cell);
    if (Object.hasOwn(saved, 'bodyHidden')) cell.children[0].hidden = saved.bodyHidden;
    else delete cell.children[0].hidden;
    header.size = { px: 22 };
  } else {
    const saved = transferSize(cell, {});
    if (Object.hasOwn(cell.children[0], 'hidden')) saved.bodyHidden = cell.children[0].hidden;
    props.folded = saved;
  }
  return finish(result);
}
export function splitCell(layout, id, direction) {
  if (isFolded(findCell(layout, id))) layout = toggleFoldCell(layout, id);
  const result = editable(layout, id);
  const type = ({ left: 'row', right: 'row', up: 'column', down: 'column', x: 'row', y: 'column', horizontal: 'row', vertical: 'column' })[direction];
  if (!type) throw new Error('Split direction must be left, right, up or down');
  if (cells(result).length >= MAX_CELLS) throw new Error(`Focus view supports at most ${MAX_CELLS} cells`);
  const cell = findCell(result, id);
  const added = newCell();
  const wrapper = transferSize(cell, group(type, direction === 'left' || direction === 'up' ? [added, cell] : [cell, added]));
  // The old outer size belongs to the wrapper. Child sizes now describe a new
  // axis and must not inherit fixed pixels or constraints from that old slot.
  neutralSize(cell);
  neutralSize(added);
  replace(result.children[1], id, wrapper);
  return finish(result);
}
// Detach without validating the intermediate tree: relocation and merging must
// finish their atomic edits before terminal uniqueness/count validation.
function detachCell(layout, id, destination) {
  function prune(node) {
    if (node.id === id) return null;
    if (isCell(node)) return node;
    const previousLength = node.children.length;
    const children = node.children.map(prune);
    // Destination indexes describe the original child boundaries. A removed
    // branch before that boundary shifts it; a collapsed survivor does not.
    if (node.id === destination?.groupId) {
      destination.index = children.slice(0, destination.index).filter(Boolean).length;
    }
    node.children = children.filter(Boolean);
    // Protect even a temporarily empty destination (e.g. the last leaf's
    // parent), and never replace the stable board during an atomic move.
    if (node.id === destination?.groupId) return node;
    if (!node.children.length) return null;
    // Collapse only a subdivision that just lost a sibling, not unrelated
    // pre-existing one-child containers whose axis may carry distinct sizing.
    if (node.id !== 'fv-board' && previousLength > 1 && node.children.length === 1) return transferSize(node, node.children[0]);
    return node;
  }
  layout.children[1] = prune(layout.children[1]);
}
// Search only the authored board tree, never cell internals or the toolbar.
function boardLocation(layout, id) {
  function walk(node, parent) {
    if (node.id === id) return { node, parent };
    if (!isCell(node)) for (const child of node.children || []) {
      const found = walk(child, node);
      if (found) return found;
    }
  }
  return walk(layout.children[1], null);
}
// Insert into an existing split without manufacturing a wrapper. Protect the
// destination while pruning, including when it is an ancestor of the source.
export function moveCellToGroup(layout, cellId, groupId, index) {
  const result = editable(layout);
  const source = findCell(result, cellId);
  if (!source) throw new Error(`Focus cell not found: ${cellId}`);
  const destination = boardLocation(result, groupId)?.node;
  if (!destination || isCell(destination) || !['row', 'column'].includes(destination.type)) {
    throw new Error(`Focus group not found: ${groupId}`);
  }
  if (!Number.isInteger(index) || index < 0 || index > destination.children.length) {
    throw new Error('Group index must be an integer within child boundaries');
  }
  const sameGroup = destination.children.includes(source);
  const boundary = { groupId, index };
  detachCell(result, cellId, boundary);
  if (!sameGroup) neutralSize(source);
  destination.children.splice(boundary.index, 0, source);
  return finish(result);
}
// Promotion uses the old parent's trailing boundary even if pruning collapses
// that parent to its survivor or removes it entirely.
export function promoteCell(layout, cellId) {
  const result = editable(layout);
  if (!findCell(result, cellId)) throw new Error(`Focus cell not found: ${cellId}`);
  const parent = boardLocation(result, cellId).parent;
  if (parent.id === 'fv-board') return finish(result);
  const grandparent = boardLocation(result, parent.id).parent;
  return moveCellToGroup(result, cellId, grandparent.id, grandparent.children.indexOf(parent) + 1);
}
export function reorderCell(layout, cellId, delta) {
  if (delta !== -1 && delta !== 1) throw new Error('Cell reorder delta must be -1 or 1');
  const result = editable(layout);
  const source = findCell(result, cellId);
  if (!source) throw new Error(`Focus cell not found: ${cellId}`);
  const parent = boardLocation(result, cellId).parent;
  const index = parent.children.indexOf(source);
  const next = index + delta;
  if (next < 0 || next >= parent.children.length) return finish(result);
  return moveCellToGroup(result, cellId, parent.id, delta === 1 ? index + 2 : next);
}
export function removeCell(layout, id) {
  const result = editable(layout, id);
  if (cells(result).length === 1) return assignCell(result, id, null);
  detachCell(result, id);
  return finish(result);
}
// Move an existing cell into a new subdivision of the target's slot. The
// wrapper inherits that slot; both children start with equal authored weights.
export function relocateCell(layout, sourceId, targetId, direction) {
  if (!['left', 'right', 'up', 'down'].includes(direction)) throw new Error('Relocate direction must be left, right, up or down');
  const result = editablePair(layout, sourceId, targetId);
  if (sourceId === targetId) return finish(result);
  const source = findCell(result, sourceId);
  detachCell(result, sourceId);
  const target = findCell(result, targetId);
  const before = direction === 'left' || direction === 'up';
  const type = direction === 'left' || direction === 'right' ? 'row' : 'column';
  const wrapper = transferSize(target, group(type, before ? [source, target] : [target, source]));
  neutralSize(source);
  neutralSize(target);
  replace(result.children[1], targetId, wrapper);
  return finish(result);
}
// Preserve all tabs (including empty ones), selecting the source's active tab.
export function mergeCells(layout, sourceId, targetId) {
  const result = editablePair(layout, sourceId, targetId);
  if (sourceId === targetId) return finish(result);
  const source = findCell(result, sourceId);
  const target = findCell(result, targetId);
  const props = cellHeader(target).content.props;
  const offset = panelTabs(target).length;
  props.tabs = [...panelTabs(target), ...panelTabs(source)];
  props.activeTab = offset + activeTab(source);
  setActiveSelection(target, props.tabs[props.activeTab]);
  detachCell(result, sourceId);
  return finish(result);
}
export function reshape(layout, columns, rows) {
  dimensions(columns, rows);
  const result = editable(layout);
  const entries = cells(result);
  const occupied = entries.filter(cell => panelTabs(cell).some(Boolean));
  const capacity = columns * rows;
  if (occupied.length > capacity) throw new Error(`Grid has ${capacity} cells but ${occupied.length} are occupied; reshape would lose terminals`);
  const retained = [...occupied, ...entries.filter(cell => !panelTabs(cell).some(Boolean))].slice(0, capacity);
  while (retained.length < capacity) retained.push(newCell());
  retained.forEach(neutralSize);
  result.children[1] = transferSize(result.children[1], boardGrid(columns, rows, retained));
  return finish(result);
}
export function addCell(layout) {
  const result = editable(layout);
  if (cells(result).length >= MAX_CELLS) throw new Error(`Focus view supports at most ${MAX_CELLS} cells`);
  const board = result.children[1];
  // Retain every existing split (including dragged sizes) inside a stable board.
  const previous = neutralSize({ ...board, id: uid('split') });
  previous.size.weight = cells(result).length;
  result.children[1] = transferSize(board, group('row', [previous, newCell()], 'fv-board'));
  return finish(result);
}
export function catalog(spaces, panes, terminals, query = '') {
  const live = new Map(terminals.map(terminal => [terminal.address, terminal]));
  const needle = query.trim().toLowerCase();
  const matches = values => values.filter(value => value != null).join(' ').toLowerCase().includes(needle);
  const result = [];
  for (const space of spaces) for (const tab of space.tabs || []) {
    const members = panes.filter(pane => pane.tab === tab.id);
    const unsupportedCount = members.filter(pane => pane.terminal == null).length;
    const allChoices = members.filter(pane => pane.terminal != null).map(pane => {
      const terminal = live.get(pane.terminal);
      return {
        terminal: pane.terminal, tabId: tab.id, tabName: tab.name || '', spaceName: space.name || '', machine: space.machine ?? null,
        title: pane.title || terminal?.title || '', cwd: pane.cwd || terminal?.cwd || '',
        ...(!terminal || terminal.state !== 'live' ? { unavailable: true } : {}),
      };
    });
    const tabMatches = matches([space.name, space.machine, tab.name]);
    const choices = tabMatches ? allChoices : allChoices.filter(choice => matches([choice.terminal, choice.title, choice.cwd]));
    if (!needle || tabMatches || choices.length) result.push({ space, tab, choices, unsupportedCount });
  }
  return result;
}
