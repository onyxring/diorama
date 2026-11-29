import type { World, Room } from '../model/world';
import type { Shape } from '../model/types';
import { SHAPES, ensureTypeDef, typeDef, applyTypeDefaults, saveTypes, addCompassExits, deleteTypeDef } from '../model/types';
import { makePropertyList } from './propertyEditor';

// The shared type library (see model/types.ts): for each type, the shape its objects draw as
// (appearance only, never exported) and the properties new objects of that type start with.
export function openTypes(world: World, types: () => string[], onMapChange: () => void): void {
  const onChange = () => { saveTypes(); onMapChange(); };
  const overlay = document.createElement('div');
  overlay.className = 'sheet settings-sheet';
  document.body.appendChild(overlay);
  let current = types()[0] ?? 'object';

  const render = () => {
    const def = typeDef(current);
    const count = world.rooms.filter((r) => (r.type || 'object').toLowerCase() === current.toLowerCase()).length;
    overlay.innerHTML = `
      <div class="settings-panel">
        <h2>Types</h2>
        <div class="type-tabs">
          ${types().map((t) => `<button class="type-tab ${t.toLowerCase() === current.toLowerCase() ? 'on' : ''}" data-t="${esc(t)}">${esc(t)}</button>`).join('')}
        </div>
        <div class="world-new">
          <input class="field-input" id="type-new" type="text" placeholder="New type…"/>
          <button class="btn" id="type-add">Add</button>
        </div>
        <label class="field-label">Shape
          <select class="field-input" id="type-shape">
            ${SHAPES.map((x) => `<option value="${x.id}" ${x.id === (def?.shape ?? 'box') ? 'selected' : ''}>${x.label}</option>`).join('')}
          </select>
        </label>
        <div id="type-props"></div>
        <button class="btn" id="type-compass" title="Add n_to … out_to: the direction handles on the canvas follow these">＋ Compass exits</button>
        <button class="btn" id="type-apply" ${count ? '' : 'disabled'}>Add these to existing ${esc(current)} objects (${count})</button>
        <div class="settings-actions">
          <button class="btn type-delete" id="type-delete">Delete ${esc(current)}</button>
          <button class="btn" id="types-done">Done</button>
        </div>
      </div>`;

    overlay.querySelectorAll<HTMLButtonElement>('.type-tab').forEach((b) =>
      b.addEventListener('click', () => { current = b.dataset.t!; render(); }));

    const add = () => {
      const v = overlay.querySelector<HTMLInputElement>('#type-new')!.value.trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) return;
      current = ensureTypeDef(v).name;
      onChange(); render();
    };
    overlay.querySelector('#type-add')!.addEventListener('click', add);
    overlay.querySelector<HTMLInputElement>('#type-new')!.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });

    overlay.querySelector<HTMLSelectElement>('#type-shape')!.addEventListener('change', (e) => {
      ensureTypeDef(current).shape = (e.target as HTMLSelectElement).value as Shape;
      onChange();
    });

    // The property editor works on anything with a `properties` list, so it edits the type's
    // defaults directly.
    const holder = ensureTypeDef(current) as unknown as Room;
    overlay.querySelector('#type-props')!.appendChild(makePropertyList(world, holder, onChange, 'Default properties'));

    overlay.querySelector('#type-compass')!.addEventListener('click', () => {
      addCompassExits(ensureTypeDef(current));
      onChange(); render();
    });

    // Deleting can't be undone, so it asks first. Objects of the type keep it as their type name
    // (it stays in the lists while any use it), losing only its shape and default properties.
    overlay.querySelector('#type-delete')!.addEventListener('click', () => {
      const note = count ? `\n\n${count} object${count > 1 ? 's' : ''} on this map keep "${current}" as their type, drawn as boxes with no defaults.` : '';
      if (!window.confirm(`Delete the type "${current}" from your library?${note}`)) return;
      deleteTypeDef(current);
      current = types()[0] ?? 'object';
      onChange(); render();
    });

    overlay.querySelector('#type-apply')!.addEventListener('click', () => {
      for (const r of world.rooms) {
        if ((r.type || 'object').toLowerCase() === current.toLowerCase()) applyTypeDefaults(r);
      }
      onChange(); render();
    });
  };

  const close = () => overlay.remove();
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
  overlay.addEventListener('click', (e) => { if ((e.target as HTMLElement).id === 'types-done') close(); });
  render();
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}
