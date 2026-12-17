import type { Room, World } from '../model/world';
import { setShortName, setObjectName, regenerateObjectName, printedName } from '../model/world';
import { SHAPES, typeShape, applyTypeDefaults, typeNames } from '../model/types';
import { collapsible, isCollapsed, setCollapsed } from './collapse';
import type { Shape } from '../model/types';
import { makeDictField } from '../speech/dictateField';
import { makePropertyList } from './propertyEditor';
import { makeTypeSelect } from './typeSelect';

// The right-hand property panel (collapsible). Edits write straight through to the model
// (the source of truth) and re-render the canvas. Shows a single object's fields, or — when
// several are selected in "Select" mode — a bulk editor that applies to all of them.
export class Panel {
  private body: HTMLElement;
  private collapsed = isCollapsed('panel');                // remembered on this device; selecting doesn't reopen it

  constructor(
    private root: HTMLElement,
    private world: World,
    private onChange: () => void,
    private onPickParent: (cb: (parent: Room) => void) => void,
  ) {
    root.classList.add('panel');
    root.classList.toggle('collapsed', this.collapsed);
    root.innerHTML = `
      <button class="panel-toggle" title="Show/hide properties">⟩</button>
      <div class="panel-body"></div>`;
    this.body = root.querySelector('.panel-body')!;
    root.querySelector('.panel-toggle')!.addEventListener('click', () => this.toggle());
    // Remember which field was last in use, so selecting another object keeps working in it.
    this.body.addEventListener('focusin', (e) => {
      const t = e.target as HTMLElement;
      const row = t.closest<HTMLElement>('.prop[data-key]');
      const key = row ? `prop:${row.dataset.key}` : t.closest<HTMLElement>('[data-focus-key]')?.dataset.focusKey;
      if (key) this.lastFocus = key;
    });
    this.show(null);
  }

  private lastFocus = '';

  /** Focus the field last in use if this object has it; a brand-new object gets its Display Name. */
  private restoreFocus(room: Room, displayName: HTMLElement) {
    let target: HTMLElement | null = null;
    if (this.lastFocus.startsWith('prop:')) {
      const row = [...this.body.querySelectorAll<HTMLElement>('.prop[data-key]')].find((r) => `prop:${r.dataset.key}` === this.lastFocus);
      target = row?.querySelector<HTMLElement>('.prop-value textarea, .prop-value input:not([type=checkbox]), .prop-value select, .prop-value button') ?? null;
    } else if (this.lastFocus) {
      target = this.body.querySelector<HTMLElement>(`[data-focus-key="${this.lastFocus}"]`);
    }
    if (!target && !room.properties.some((p) => p.key === 'short_name')) target = displayName;
    target?.focus({ preventScroll: false });
  }

  setWorld(w: World) { this.world = w; this.show(null); }
  toggle() { this.collapsed = !this.collapsed; setCollapsed('panel', this.collapsed); this.root.classList.toggle('collapsed', this.collapsed); }

  // Types already used in this world — the options offered by the Type combo box.
  private distinctTypes(): string[] {
    return typeNames(this.world);
  }

  private shown: Room[] = [];
  /** Re-render the current selection (after something else changed the world). */
  refresh(): void { this.showSelection(this.shown.filter((r) => this.world.rooms.includes(r))); }

  /** Convenience for single selection / clearing. */
  show(room: Room | null): void { this.showSelection(room ? [room] : []); }

  /** Render for the current selection: empty hint, single editor, or bulk editor. */
  showSelection(rooms: Room[]): void {
    this.shown = rooms;
    this.body.innerHTML = '';
    if (rooms.length === 0) return this.showEmpty();
    if (rooms.length === 1) this.showOne(rooms[0]);
    else this.showBulk(rooms);
  }

  private showEmpty(): void {
    const hint = div('panel-empty');
    hint.textContent = 'Hold on empty space to add an object, or double-tap and hold to add one and name it by voice. Tap an object to edit it.';
    this.body.appendChild(hint);
  }

  // ── single object ─────────────────────────────────────────────────────────────
  private showOne(room: Room): void {
    // Name (printed / short name) — dictatable. Derives the object id only while none is set.
    const idField = textField('Object name', room.name, (v) => { setObjectName(this.world, room, v); this.onChange(); });
    const syncId = () => { idField.input.value = room.name; };
    const regen = button('field-btn', '↻', () => { regenerateObjectName(this.world, room); syncId(); this.onChange(); });
    regen.title = 'Regenerate from the Display Name';
    const idWrap = div('field-wrap');
    idWrap.append(idField.input, regen);
    idField.row.appendChild(idWrap);

    const name = makeDictField({
      label: 'Display Name', value: printedName(room), trimPunct: true,
      onInput: (v) => { setShortName(this.world, room, v); syncId(); this.onChange(); },
    });
    // Capitalize Each Word — locations are usually titled ("The Dining Room"); objects aren't.
    const cap = button('field-btn', 'Aa', () => {
      const v = titleCase(name.input.value);
      name.input.value = v; setShortName(this.world, room, v); syncId(); this.onChange();
    });
    cap.title = 'Capitalize Each Word (for locations)';
    name.row.querySelector('.field-wrap')?.appendChild(cap);

    // Type — a dropdown of types in use, with "+" to add a new one.
    const type = labeledRow('Type', makeTypeSelect({
      value: room.type || 'object',
      options: () => this.distinctTypes(),
      onChange: (v) => { room.type = v || 'object'; applyTypeDefaults(room); this.show(room); this.onChange(); },
    }));

    // Shape: appearance only. Follows the type's shape (set under Types) unless overridden here.
    const shapeRow = div('field');
    const renderShape = () => {
      const typeLabel = SHAPES.find((x) => x.id === typeShape(room.type || 'object'))!.label;
      shapeRow.innerHTML = `<label class="field-label">Shape</label>
        <div class="field-wrap"><select class="field-input">
          <option value="" ${room.shape ? '' : 'selected'}>As type (${typeLabel})</option>
          ${SHAPES.map((x) => `<option value="${x.id}" ${x.id === room.shape ? 'selected' : ''}>${x.label}</option>`).join('')}
        </select></div>`;
      shapeRow.querySelector('select')!.addEventListener('change', (e) => {
        const v = (e.target as HTMLSelectElement).value as Shape | '';
        if (v) room.shape = v; else delete room.shape;
        this.onChange();
      });
    };
    renderShape();

    const parent = this.parentField(room);
    const props = makePropertyList(this.world, room, () => this.onChange());


    // Order: the object name (pinned while scrolling), the collapsible Object block (type, shape,
    // parent), Display Name, properties.
    this.body.append(idField.row, collapsible('panel:object', 'Object', [type, shapeRow, parent]), name.row, props);
    idField.input.dataset.focusKey = 'objname';
    name.input.dataset.focusKey = 'display';
    idField.row.classList.add('panel-sticky');                  // the object name stays in view while scrolling
    if (!this.collapsed) this.restoreFocus(room, name.input);   // no focusing (or iPad keyboard) while hidden
  }

  // Parent: a read-only display of the chosen object + a Choose button (pick on canvas) + clear.
  private parentField(room: Room): HTMLElement {
    const row = div('field');
    const label = document.createElement('label');
    label.className = 'field-label';
    label.textContent = 'Parent';

    const wrap = div('field-wrap');
    const view = document.createElement('div');
    view.className = 'field-input parent-view';
    const render = () => {
      const p = room.parent ? this.world.rooms.find(r => r.id === room.parent) : undefined;
      view.textContent = p ? (p.name || '(unnamed)') : '—';   // object name (unique), not short name
      view.classList.toggle('muted', !p);
    };
    render();

    const choose = button('field-btn', 'Choose', () => {
      this.onPickParent((picked) => {
        if (picked.id !== room.id) { room.parent = picked.id; render(); this.onChange(); }
      });
    });
    const clear = button('field-btn', '×', () => { delete room.parent; render(); this.onChange(); });
    clear.title = 'Clear parent';

    wrap.append(view, choose, clear);
    row.append(label, wrap);
    return row;
  }

  // ── bulk (multi-select) ────────────────────────────────────────────────────────
  private showBulk(rooms: Room[]): void {
    const head = div('panel-empty');
    head.textContent = `${rooms.length} objects selected`;

    // Type applies to all selected. Shows the shared type (or object if they differ).
    const shared = rooms.every(r => r.type === rooms[0].type) ? (rooms[0].type || 'object') : 'object';
    const type = labeledRow('Type (all selected)', makeTypeSelect({
      value: shared,
      options: () => this.distinctTypes(),
      onChange: (v) => { const t = v || 'object'; for (const r of rooms) r.type = t; this.onChange(); },
    }));

    this.body.append(head, type);
  }
}

// ── small DOM helpers ────────────────────────────────────────────────────────────
function textField(label: string, value: string, onCommit: (v: string) => void): { row: HTMLElement; input: HTMLInputElement } {
  const row = div('field');
  const lab = document.createElement('label');
  lab.className = 'field-label';
  lab.textContent = label;
  const input = document.createElement('input');
  input.className = 'field-input';
  input.type = 'text';
  input.value = value;
  // Commit on change (blur/enter) so identifier de-duplication doesn't fight the cursor.
  input.addEventListener('change', () => onCommit(input.value));
  row.append(lab, input);
  return { row, input };
}

// Wrap a control in a labeled field row.
function labeledRow(label: string, control: HTMLElement): HTMLElement {
  const row = div('field');
  const lab = document.createElement('label');
  lab.className = 'field-label';
  lab.textContent = label;
  row.append(lab, control);
  return row;
}

function button(cls: string, text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function div(cls: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  return d;
}

function titleCase(s: string): string {
  return s.replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
}
