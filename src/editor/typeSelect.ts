import { ensureTypeDef, saveTypes } from '../model/types';

// A type picker: a native <select> of the types in the library or in use, plus a "+" button to
// add a new one. Picking "+" swaps the dropdown for a small text input (✓ to add, × to cancel).
// This replaces the <datalist> combo, which popped a focus-stealing bubble on some platforms.

export interface TypeSelectOpts {
  value: string;
  options: () => string[];        // evaluated on each (re)render, so it reflects current types
  onChange: (v: string) => void;
  placeholder?: string;
}

export function makeTypeSelect(o: TypeSelectOpts): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'type-select';
  let value = o.value || 'object';

  // Fill (or refill) the options from the current types, keeping the selected one.
  const fill = (sel: HTMLSelectElement) => {
    sel.innerHTML = '';
    const seen = new Set<string>();
    for (const t of [value, ...o.options()]) {
      const key = (t || '').trim();
      if (!key || seen.has(key.toLowerCase())) continue;
      seen.add(key.toLowerCase());
      const op = document.createElement('option');
      op.value = key; op.textContent = key; op.selected = key === value;
      sel.appendChild(op);
    }
  };

  const renderSelect = () => {
    wrap.innerHTML = '';
    const sel = document.createElement('select');
    sel.className = 'field-input';
    fill(sel);
    // Types change elsewhere (Types screen, other objects, other devices): refresh on opening.
    sel.addEventListener('pointerdown', () => fill(sel));
    sel.addEventListener('focus', () => fill(sel));
    sel.addEventListener('change', () => { value = sel.value; o.onChange(value); });
    wrap.append(sel, mkBtn('+', 'Add a new type', renderInput));
  };

  const renderInput = () => {
    wrap.innerHTML = '';
    const input = document.createElement('input');
    input.className = 'field-input';
    input.type = 'text';
    input.placeholder = o.placeholder || 'new type…';
    // A new type joins the shared type library, so it shows up in Types and on every map.
    const commit = () => {
      const v = input.value.trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) { ensureTypeDef(v); saveTypes(); value = v; o.onChange(value); }
      renderSelect();
    };
    input.addEventListener('keydown', (e) => {
      const k = (e as KeyboardEvent).key;
      if (k === 'Enter') commit(); else if (k === 'Escape') renderSelect();
    });
    wrap.append(input, mkBtn('✓', 'Add', commit), mkBtn('×', 'Cancel', renderSelect));
    input.focus();
  };

  renderSelect();
  return wrap;
}

function mkBtn(text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'field-btn'; b.textContent = text; b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

// One-touch type buttons for the toolbar. The most-used types (by objects on the map, then
// object/room first) get a button each; any beyond `max` go in a "more" dropdown.
export interface TypeButtonsOpts {
  value: string;
  types: string[];
  usage: (t: string) => number;
  glyph: (t: string) => string;
  onChange: (v: string) => void;
  max?: number;
}

export function makeTypeButtons(o: TypeButtonsOpts): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'type-buttons';
  const max = o.max ?? 4;
  const base = ['object', 'room'];
  const rank = (t: string) => { const i = base.indexOf(t.toLowerCase()); return i < 0 ? base.length : i; };
  const ordered = [...o.types].sort((a, b) => o.usage(b) - o.usage(a) || rank(a) - rank(b) || a.localeCompare(b));
  const top = ordered.slice(0, max), rest = ordered.slice(max);
  let value = o.value;

  const pick = (v: string) => { value = v; o.onChange(v); paint(); };
  const buttons = top.map((t) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn type-btn'; b.title = `New objects are ${t}`;
    b.innerHTML = `<span class="type-btn-glyph">${o.glyph(t)}</span>`;
    b.append(t);
    b.addEventListener('click', () => pick(t));
    wrap.appendChild(b);
    return { t, b };
  });
  let more: HTMLSelectElement | null = null;
  if (rest.length) {
    more = document.createElement('select');
    more.className = 'field-input type-more'; more.title = 'Other types';
    more.addEventListener('change', () => { if (more!.value) pick(more!.value); });
    wrap.appendChild(more);
  }
  wrap.appendChild(mkBtn('+', 'Add a new type', () => {
    const input = document.createElement('input');
    input.className = 'field-input type-new'; input.placeholder = 'new type…';
    const done = (ok: boolean) => {
      const v = input.value.trim();
      input.remove();
      if (ok && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) { ensureTypeDef(v); saveTypes(); pick(v); }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); });
    input.addEventListener('blur', () => done(true));
    wrap.appendChild(input); input.focus();
  }));

  function paint() {
    for (const { t, b } of buttons) b.classList.toggle('on', t.toLowerCase() === value.toLowerCase());
    if (more) {
      more.innerHTML = '';
      const inRest = rest.find((t) => t.toLowerCase() === value.toLowerCase());
      const head = document.createElement('option');
      head.value = ''; head.textContent = inRest ? '' : 'more…'; head.hidden = !!inRest;
      more.appendChild(head);
      for (const t of rest) {
        const op = document.createElement('option');
        op.value = t; op.textContent = t; op.selected = t === inRest;
        more.appendChild(op);
      }
      more.classList.toggle('on', !!inRest);
    }
  }
  paint();
  return wrap;
}
