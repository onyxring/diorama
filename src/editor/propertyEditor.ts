import type { World, Room, Property, PropType } from '../model/world';
import {
  PROP_TYPES, isArrayType, propType, coerceValue, emptyValue,
  upsertProperty, removeProperty, defaultPropType, refTarget,
} from '../model/world';
import { I6_ATTRIBUTES } from '../model/stdlib';
import { activeExporter, isTyped, canType } from '../export';
import { choiceOptions, saveTypes, propertyLayout, resolveChoice } from '../model/types';
import { makeDictField } from '../speech/dictateField';
import { isCollapsed, setCollapsed } from './collapse';
import { beginDictation, endDictation } from '../speech/dictate';

// A typed property list for one object. Each property carries a Beguile TYPE (string, int,
// array<dictionaryWord>, …) that decides its editor: dictatable prose, number, flag, single
// dictionary word, or a one-per-line list. Known keys (description, name, dark, …) default to
// their common type; the user can change any of them, and the editor swaps to match. A
// `description` row is always offered even before it exists.

/** The property list. The panel shows it straight after the Object block (your own sections
 *  organise it); the Types screen gives it a plain heading. */
export function makePropertyList(world: World, room: Room, onChange: () => void, heading?: string): HTMLElement {
  const host = el('div', 'prop-list');

  // On an object, the type's properties come first in the type's order and are fixed here (the
  // Types screen orders them); the object's own extras follow and can be dragged. The Types
  // screen itself (a type's defaults, no id) can reorder everything.
  const isObject = !!room.id;
  const fixedKeys = new Set<string>();
  const rowsToShow = (): Property[] => {
    const layout = propertyLayout(room);
    fixedKeys.clear();
    for (const r of layout) if (r.fromType) fixedKeys.add(r.p.key);
    let rows = layout.map((r) => r.p);
    // Always offer the most common three (description, name, attributes) at the top.
    for (const [key, type] of [['attributes', 'attributes'], ['name', 'words'], ['description', 'text']] as const) {
      if (!rows.some((p) => p.key === key)) { rows = [{ key, value: type === 'text' ? '' : [], type }, ...rows]; if (isObject) fixedKeys.add(key); }
    }
    if (!isObject) return rows;
    // On an object, the type's properties still waiting for a value sink to the bottom; a type
    // section left with nothing filled in drops out.
    const blank = (p: Property) => !p.section && fixedKeys.has(p.key) && isBlank(p.value);
    const filled = rows.filter((p) => !blank(p));
    const top = filled.filter((p, i) => !(p.section && fixedKeys.has(p.key) && (i + 1 === filled.length || filled[i + 1].section)));
    return [...top, ...rows.filter(blank)];
  };
  const fixed = (key: string) => isObject && fixedKeys.has(key);

  // Drag a row by its ⠿ handle to reorder. A section header carries its properties with it.
  // The new order (including the always-offered rows, which become real properties so their
  // place sticks) is written back to the object when the drag ends.
  const startDrag = (e: PointerEvent, rowEl: HTMLElement) => {
    e.preventDefault();
    // Listen on the window: moving the row in the DOM would drop pointer capture on the handle.
    const pid = e.pointerId;
    const all = () => [...host.querySelectorAll<HTMLElement>(':scope > [data-key]')];
    const movable = () => all().filter((x) => !fixed(x.dataset.key!));
    const group = [rowEl];
    if (rowEl.classList.contains('prop-section')) {
      for (let n = rowEl.nextElementSibling as HTMLElement | null; n?.dataset.key && !n.classList.contains('prop-section'); n = n.nextElementSibling as HTMLElement | null) group.push(n);
    }
    for (const g of group) g.classList.add('dragging');
    const addEl = host.querySelector<HTMLElement>(':scope > .prop-add')!;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      let before: HTMLElement = addEl;
      for (const x of movable()) {
        if (group.includes(x) || x.hidden) continue;
        const r = x.getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) { before = x; break; }
      }
      for (const g of group) host.insertBefore(g, before);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const byKey = new Map(rowsToShow().map((p) => [p.key, p]));
      const ordered = movable().map((x) => byKey.get(x.dataset.key!)!).filter(Boolean);
      const stay = isObject ? room.properties.filter((p) => !ordered.includes(p))
        : all().map((x) => byKey.get(x.dataset.key!)!).filter((p) => p && !ordered.includes(p));
      room.properties = isObject ? [...stay, ...ordered]
        : [...ordered, ...room.properties.filter((p) => !ordered.includes(p))];
      onChange();
      render();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const render = () => {
    host.innerHTML = '';
    if (heading) { const head = el('div', 'prop-list-head'); head.textContent = heading; host.appendChild(head); }
    const rows = rowsToShow();
    const shown = rows.map((r) => r.key);
    let hiding = false;                                  // inside a collapsed section
    for (const p of rows) {
      let rowEl: HTMLElement;
      if (p.section) {
        rowEl = sectionRow(room, p, onChange, render, shown, fixed(p.key));
        hiding = isCollapsed(`section:${p.key}`);
      } else {
        rowEl = propRow(world, room, p, onChange, render, shown, fixed(p.key));
        rowEl.hidden = hiding;
      }
      rowEl.dataset.key = p.key;
      if (!fixed(p.key)) {
        const handle = el('span', 'drag-handle');
        handle.textContent = '⠿';
        handle.title = 'Drag to reorder';
        handle.addEventListener('pointerdown', (e) => startDrag(e, rowEl));
        (rowEl.querySelector('.prop-head') ?? rowEl).prepend(handle);
      } else rowEl.classList.add('prop-fixed');           // the type fixes its place: no handle, no gutter
      // Not filled in yet: dimmed, still editable; brightens as soon as it gets a value.
      if (!p.section && isBlank(p.value)) {
        rowEl.classList.add('prop-blank');
        rowEl.addEventListener('input', () => rowEl.classList.remove('prop-blank'));
        rowEl.addEventListener('change', () => rowEl.classList.remove('prop-blank'));
      }
      host.appendChild(rowEl);
    }
    host.appendChild(addRow(room, onChange, render, shown));
  };

  render();
  return host;
}

function propRow(_world: World, room: Room, p: Property, onChange: () => void, rerender: () => void, shown: string[], fromType = false): HTMLElement {
  const type = propType(p);
  const row = el('div', 'prop');

  const head = el('div', 'prop-head');
  const key = el('span', 'prop-key');
  key.textContent = p.key;
  key.title = fromType ? `Defined by the ${room.type} type: rename it in Types` : 'Tap to rename';
  // Tap the name to rename it in place: Enter or leaving the field keeps it, Escape cancels.
  // A property the type defines is renamed in the Types screen instead.
  if (!fromType) key.addEventListener('click', () => {
    const i = input('text', p.key);
    i.className = 'field-input prop-key-edit';
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      const next = i.value.trim().toLowerCase().replace(/\s+/g, '_');
      if (keep && next && next !== p.key && /^[a-z_][a-z0-9_]*$/.test(next)
          && !shown.includes(next) && !room.properties.some((q) => q.key === next)) {
        if (!room.properties.includes(p)) room.properties.push(p);   // an offered-but-unset row
        p.key = next;
        onChange();
      }
      rerender();
    };
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    i.addEventListener('blur', () => finish(true));
    key.replaceWith(i);
    i.focus(); i.select();
  });

  const sel = document.createElement('select');
  sel.className = 'prop-type';
  for (const t of PROP_TYPES) {
    const o = document.createElement('option');
    o.value = t; o.textContent = activeExporter().kindLabel(t); o.selected = t === type;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => {
    const nt = sel.value as PropType;
    upsertProperty(room, p.key, coerceValue(p.value, nt), nt);   // keep the value, reshaped
    onChange();
    rerender();                                                  // swap the editor to match
  });
  // A choice's type is a name you declare yourself, so it's a text box where other kinds have
  // the dropdown. Typing one of the dropdown's kinds (string, int, …) switches back to it.
  let kindCtl: HTMLSelectElement | HTMLInputElement = sel;
  if (type === 'choice') {
    const { owner } = choiceOptions(room, p);
    const box = input('text', owner.choiceType ?? '');
    box.className = 'prop-type prop-choice-type';
    box.placeholder = 'choice type';
    box.title = 'The type its values belong to, e.g. moodKind (an enum you declare). Type a kind such as string to change kind.';
    box.addEventListener('change', () => {
      const v = box.value.trim();
      const kind = PROP_TYPES.find((t) => t !== 'choice' && (t === v || activeExporter().kindLabel(t).toLowerCase() === v.toLowerCase()));
      if (kind) { upsertProperty(room, p.key, coerceValue(p.value, kind), kind); onChange(); rerender(); return; }
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) owner.choiceType = v; else delete owner.choiceType;
      saveTypes(); onChange(); rerender();
    });
    kindCtl = box;
  }

  // Whether the export writes the type (`string description = …;`) or just assigns.
  const typedBox = el('label', 'prop-typed') as HTMLLabelElement;
  const cb = document.createElement('input');
  cb.type = 'checkbox'; cb.checked = isTyped(activeExporter(), resolveChoice(room, p));
  cb.addEventListener('change', () => { p.typed = cb.checked; onChange(); });
  typedBox.title = 'Write the type in the export';
  typedBox.append(cb, document.createTextNode('typed'));

  const del = fieldBtn('×', () => { removeProperty(room, p.key); onChange(); rerender(); });
  del.title = fromType ? 'Clear (back to the type default)' : 'Remove property';
  if (fromType) kindCtl.disabled = true;                 // the type sets the kind

  const controls = el('div', 'prop-ctl');                     // wraps under the name as one unit
  if (canType(activeExporter(), resolveChoice(room, p))) controls.append(typedBox);  // only where the export target declares types
  controls.append(kindCtl, del);
  head.append(key, controls);
  const value = el('div', 'prop-value');
  value.appendChild(valueEditor(_world, room, p, type, onChange));
  row.append(head, value);
  return row;
}

function valueEditor(world: World, room: Room, p: Property, type: PropType, onChange: () => void): HTMLElement {
  if (type === 'choice') return choiceEditor(room, p, onChange);

  if (type === 'object') {                            // another object: by its object name, or free text
    const i = input('text', refTarget(world, p)?.name || String(p.value ?? ''));
    i.placeholder = 'object name';
    const list = document.createElement('datalist');
    list.id = `objs-${Math.random().toString(36).slice(2)}`;
    for (const r of world.rooms) if (r !== room && r.name) list.appendChild(Object.assign(document.createElement('option'), { value: r.name }));
    i.setAttribute('list', list.id);
    i.addEventListener('change', () => {
      const t = i.value.trim();
      const hit = world.rooms.find((r) => r.name && r.name.toLowerCase() === t.toLowerCase());
      upsertProperty(room, p.key, hit ? hit.id : t, 'object'); onChange();
    });
    const wrap = el('div', 'prop-ref');
    wrap.append(i, list);
    return wrap;
  }

  if (type === 'bool') {
    const wrap = el('label', 'prop-bool') as HTMLLabelElement;
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = p.value === true;
    const span = document.createElement('span');
    span.textContent = cb.checked ? 'on' : 'off';
    cb.addEventListener('change', () => {
      span.textContent = cb.checked ? 'on' : 'off';
      upsertProperty(room, p.key, cb.checked, 'bool'); onChange();
    });
    wrap.append(cb, span);
    return wrap;
  }

  if (type === 'int' || type === 'uint' || type === 'float') {
    const i = input('number', String(p.value ?? 0));
    if (type === 'float') i.step = 'any'; else i.step = '1';
    if (type === 'uint') i.min = '0';
    i.addEventListener('change', () => {
      const n = type === 'float' ? parseFloat(i.value) : parseInt(i.value, 10);
      let m = Number.isFinite(n) ? n : 0;
      if (type === 'uint') m = Math.max(0, m);
      upsertProperty(room, p.key, m, type); onChange();
    });
    return i;
  }

  if (type === 'word') {                              // a single word — dictatable
    const f = makeDictField({
      label: '', value: String(p.value ?? ''), replace: true,
      onInput: (v) => { upsertProperty(room, p.key, v.trim().split(/\s+/)[0] || '', 'word'); onChange(); },
    });
    return f.row;
  }

  if (type === 'ints') {                                // numbers: simple one-per-line textarea
    const ta = document.createElement('textarea');
    ta.className = 'field-input'; ta.rows = 3;
    ta.placeholder = 'one per line';
    ta.value = Array.isArray(p.value) ? p.value.join('\n') : String(p.value ?? '');
    ta.addEventListener('change', () => {
      const arr = ta.value.split(/\n/).map((s) => s.trim()).filter(Boolean);
      upsertProperty(room, p.key, arr, type); onChange();
    });
    return ta;
  }

  if (isArrayType(type)) return arrayEditor(room, p, type, onChange);   // word/string chip list

  // 'text' — dictatable prose (descriptions, messages)
  const f = makeDictField({
    label: '', multiline: true, value: String(p.value ?? ''),
    onInput: (v) => { upsertProperty(room, p.key, v, 'text'); onChange(); },
  });
  return f.row;
}

// A `choice`: a dropdown of names, and ✎ to edit the list (the type's list, when the type
// defines this property, so every object of that type changes together).
function choiceEditor(room: Room, p: Property, onChange: () => void): HTMLElement {
  const host = el('div', 'choice-edit');
  let editing = false;
  const render = () => {
    host.innerHTML = '';
    const { options, owner } = choiceOptions(room, p);
    const live = () => room.properties.find((x) => x.key === p.key) ?? p;
    const sel = document.createElement('select');
    sel.className = 'field-input';
    const cur = String(live().value ?? '');
    const names = cur && !options.includes(cur) ? [...options, cur] : options;   // keep a value no longer listed
    sel.innerHTML = `<option value="">—</option>` + names.map((o) =>
      `<option value="${o.replace(/"/g, '&quot;')}" ${o === cur ? 'selected' : ''}>${o}</option>`).join('');
    sel.addEventListener('change', () => { upsertProperty(room, p.key, sel.value, 'choice'); onChange(); });
    const pencil = fieldBtn(editing ? 'Done' : '✎', () => { editing = !editing; render(); });
    pencil.title = owner === p ? 'Edit the options' : `Edit the options for every ${room.type}`;
    const top = el('div', 'choice-row');
    top.append(sel, pencil);
    host.appendChild(top);
    if (!editing) return;
    const chips = el('div', 'chips kind-choice');
    const save = (next: string[]) => { owner.options = next; saveTypes(); onChange(); render(); };
    for (const o of options) {
      const chip = el('span', 'chip');
      chip.textContent = o;
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'chip-x'; x.textContent = '×';
      x.addEventListener('click', () => save(options.filter((q) => q !== o)));
      chip.appendChild(x);
      chips.appendChild(chip);
    }
    const box = input('text', '');
    box.placeholder = 'add an option, e.g. bdDefault';
    const add = () => {
      const t = box.value.trim().replace(/\s+/g, '_');
      if (t && !options.includes(t)) save([...options, t]); else box.value = '';
    };
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    const addRow = el('div', 'arr-add-wrap');
    addRow.append(box, fieldBtn('＋', add));
    host.append(chips, addRow);
    box.focus();
  };
  render();
  return host;
}

// A section header: tap the arrow to collapse what's under it, tap the title to rename, × to
// remove the header (its properties stay, joining the section above).
function sectionRow(room: Room, p: Property, onChange: () => void, rerender: () => void, shown: string[], fromType = false): HTMLElement {
  const row = el('div', 'prop-section');
  const id = `section:${p.key}`;
  const caret = el('button', 'section-caret') as HTMLButtonElement;
  caret.type = 'button';
  caret.textContent = isCollapsed(id) ? '▸' : '▾';
  caret.addEventListener('click', () => { setCollapsed(id, !isCollapsed(id)); rerender(); });
  const title = el('span', 'section-title');
  title.textContent = p.key;
  title.title = fromType ? `A ${room.type} section: rename it in Types` : 'Tap to rename';
  if (!fromType) title.addEventListener('click', () => {
    const i = input('text', p.key);
    i.className = 'field-input section-title-edit';
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      const next = i.value.trim();
      if (keep && next && next !== p.key && !shown.includes(next)) {
        const wasCollapsed = isCollapsed(id);
        p.key = next;
        if (wasCollapsed) setCollapsed(`section:${next}`, true);
        onChange();
      }
      rerender();
    };
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
    i.addEventListener('blur', () => finish(true));
    title.replaceWith(i);
    i.focus(); i.select();
  });
  const del = fieldBtn('×', () => { room.properties = room.properties.filter((q) => q !== p); onChange(); rerender(); });
  del.title = 'Remove section header';
  row.append(caret, title);
  if (!fromType) row.append(del);
  return row;
}

function addRow(room: Room, onChange: () => void, rerender: () => void, shown: string[]): HTMLElement {
  const row = el('div', 'prop-add');
  const i = input('text', '');
  i.placeholder = 'add property…';
  const add = () => {
    const key = i.value.trim().toLowerCase().replace(/\s+/g, '_');
    if (!key) return;
    if (!room.properties.some((p) => p.key === key)) {
      const t = defaultPropType(key);
      upsertProperty(room, key, emptyValue(t), t);
    }
    onChange();
    rerender();
  };
  i.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') add(); });
  // The same box names a new section; empty gives "Section 2", "Section 3", …
  const addSection = () => {
    let name = i.value.trim();
    if (!name) { let n = 1; do name = `Section ${++n}`; while (shown.includes(name)); }
    if (shown.includes(name)) return;
    room.properties.push({ key: name, value: '', section: true });
    onChange();
    rerender();
  };
  const sec = fieldBtn('＋ section', addSection);
  sec.title = 'Add a section header (named from the box, if filled)';
  row.append(i, fieldBtn('＋', add), sec);
  return row;
}

// A chip list for array<dictionaryWord> / array<string>: removable word chips, a "From name"
// seed (for dictionary words), and a "+" that reveals an input + mic to speak or type a word.
function arrayEditor(room: Room, p: Property, type: PropType, onChange: () => void): HTMLElement {
  const wordMode = type === 'words';
  const attrMode = type === 'attributes';             // identifiers, with I6 attributes suggested
  const host = el('div', 'arr-edit');
  const chips = el('div', `chips kind-${type}`);   // pills are tinted by what they hold
  const addWrap = el('div', 'arr-add-wrap');
  let adding = false;

  // Read the LIVE value from the model — for the always-offered `name`/`description` rows the
  // property may not exist yet, and upsert creates a new object, so `p` can be a stale placeholder.
  const items = (): string[] => {
    const live = room.properties.find((x) => x.key === p.key);
    const v = live ? live.value : p.value;
    return Array.isArray(v) ? v.map(String) : [];
  };
  const commit = (arr: string[]) => {
    const seen = new Set<string>(); const out: string[] = [];
    for (const raw of arr) {
      const w = raw.trim(); if (!w) continue;
      const low = w.toLowerCase();
      if (seen.has(low)) continue;            // dedupe case-insensitively
      seen.add(low);
      out.push(wordMode || attrMode ? low : w);   // dictionary words and attributes are lowercased
    }
    upsertProperty(room, p.key, out, type); onChange(); renderChips();
  };
  const addTokens = (raw: string) => {
    if (!raw.trim()) return;
    const toks = wordMode ? raw.replace(/[\u2018\u2019]/g, "'").split(/[^A-Za-z0-9'-]+/).map((t) => t.replace(/^'+|'+$/g, '')).filter(Boolean)
      : attrMode ? raw.split(/[^A-Za-z0-9_]+/).filter(Boolean)
      : [raw.trim()];
    commit([...items(), ...toks]);
  };

  const renderChips = () => {
    chips.innerHTML = '';
    for (const w of items()) {
      const chip = el('span', 'chip');
      chip.textContent = w;
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'chip-x'; x.textContent = '×';
      x.addEventListener('click', () => commit(items().filter((i) => i !== w)));
      chip.appendChild(x);
      chips.appendChild(chip);
    }
  };

  const renderAdd = () => {
    addWrap.innerHTML = '';
    if (!adding) {
      addWrap.appendChild(fieldBtn(wordMode ? '＋ word' : attrMode ? '＋ attribute' : '＋ add', () => { adding = true; renderAdd(); }));
      return;
    }
    const box = input('text', '');
    box.placeholder = wordMode ? 'say or type a word' : attrMode ? 'attribute, e.g. light' : 'say or type a value';
    if (attrMode) {
      const list = document.createElement('datalist');
      list.id = `attrs-${Math.random().toString(36).slice(2)}`;
      for (const a of I6_ATTRIBUTES) list.appendChild(Object.assign(document.createElement('option'), { value: a }));
      box.setAttribute('list', list.id);
      addWrap.appendChild(list);
    }
    const mic = document.createElement('button');
    mic.type = 'button'; mic.className = 'field-mic'; mic.textContent = '🎤'; mic.title = 'Hold to speak';
    // Speaking auto-accepts on release (no ✓ needed); the ✓/Enter is for typed words.
    attachWordMic(mic, (t) => { addTokens(t); box.value = ''; box.focus(); });
    const add = () => { addTokens(box.value); box.value = ''; box.focus(); };   // stays open for more
    box.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') add(); });
    addWrap.append(box, mic, fieldBtn('✓', add), fieldBtn('×', () => { adding = false; renderAdd(); }));
    box.focus();
  };

  host.appendChild(chips);
  if (wordMode) {
    const fromName = fieldBtn('From name', () => {
      const sn = String(room.properties.find((x) => x.key === 'short_name')?.value ?? '');
      const words = sn.replace(/[\u2018\u2019]/g, "'").split(/[^A-Za-z0-9'-]+/).map((w) => w.replace(/^'+|'+$/g, '').toLowerCase())
        .filter((w) => w && !['the', 'a', 'an'].includes(w));
      commit([...items(), ...words]);
    });
    fromName.classList.add('arr-fromname');
    fromName.title = 'Add dictionary words from the short name';
    host.appendChild(fromName);
  }
  host.appendChild(addWrap);
  renderChips();
  renderAdd();
  return host;
}

// Hold-to-talk on a mic button → one short utterance, trailing punctuation stripped, handed
// to onText. No polish (single words don't need it).
function attachWordMic(mic: HTMLButtonElement, onText: (t: string) => void): void {
  let held = false, capturing = false, working = false;
  const begin = async () => {
    if (working || capturing) return;
    held = true;
    const ok = await beginDictation('Listening… say a word');
    if (!ok) { held = false; return; }
    capturing = true; mic.classList.add('rec');
    if (!held) void end();
  };
  const end = async () => {
    held = false;
    if (!capturing) return;
    capturing = false; mic.classList.remove('rec'); mic.classList.add('busy'); working = true;
    const text = await endDictation(true);
    if (text) onText(text);
    working = false; mic.classList.remove('busy');
  };
  mic.addEventListener('pointerdown', (e) => { e.preventDefault(); mic.setPointerCapture(e.pointerId); void begin(); });
  mic.addEventListener('pointerup', (e) => { mic.releasePointerCapture?.(e.pointerId); void end(); });
  mic.addEventListener('pointercancel', () => void end());
}

// ── DOM helpers ──────────────────────────────────────────────────────────────
function el(tag: string, cls: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}
function input(type: string, value: string): HTMLInputElement {
  const i = document.createElement('input');
  i.className = 'field-input'; i.type = type; i.value = value;
  return i;
}
function fieldBtn(text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'field-btn'; b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

const isBlank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
