import type { World } from '../model/world';
import {
  listMaps, refreshMaps, currentId, switchTo, createMap, renameMap, deleteMap,
} from '../model/storage';

// Sheet for the map library: open, create, rename, delete. Calls onActivate with the map that
// should become active. The list shows the cached copy at once and refreshes from the server.
export function openWorlds(onActivate: (world: World) => void): void {
  const overlay = document.createElement('div');
  overlay.className = 'sheet settings-sheet';
  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  const activate = async (w: Promise<World>) => { onActivate(await w); close(); };

  const render = () => {
    const cur = currentId();
    overlay.innerHTML = `
      <div class="settings-panel">
        <h2>Maps</h2>
        <div class="world-list">
          ${listMaps().map((m) => `
            <div class="world-row ${m.id === cur ? 'on' : ''}">
              <button class="world-open" data-id="${esc(m.id)}">${esc(m.title)}${m.id === cur ? ' •' : ''}${m.synced ? '' : ' <span class="muted">(this device only)</span>'}</button>
              <button class="field-btn" data-act="rename" data-id="${esc(m.id)}" title="Rename">✎</button>
              <button class="field-btn" data-act="delete" data-id="${esc(m.id)}" title="Delete">🗑</button>
            </div>`).join('')}
        </div>
        <div class="world-new">
          <input class="field-input" id="world-new-name" type="text" placeholder="New map name…"/>
          <button class="btn" id="world-new-add">Add</button>
        </div>
        <div class="settings-actions"><button class="btn" id="worlds-done">Done</button></div>
      </div>`;

    overlay.querySelectorAll<HTMLButtonElement>('.world-open').forEach((b) =>
      b.addEventListener('click', () => void activate(switchTo(b.dataset.id!))));

    overlay.querySelectorAll<HTMLButtonElement>('[data-act="rename"]').forEach((b) =>
      b.addEventListener('click', async () => {
        const m = listMaps().find((x) => x.id === b.dataset.id);
        if (!m) return;
        const next = window.prompt('Rename map', m.title);
        if (next && next.trim() && next.trim() !== m.title) {
          await renameMap(m.id, next);
          if (m.id === currentId()) onActivate((await switchTo(m.id)));
          render();
        }
      }));

    overlay.querySelectorAll<HTMLButtonElement>('[data-act="delete"]').forEach((b) =>
      b.addEventListener('click', async () => {
        const m = listMaps().find((x) => x.id === b.dataset.id);
        if (!m || !window.confirm(`Delete “${m.title}” on all your devices? This can't be undone.`)) return;
        const wasCurrent = m.id === currentId();
        const now = await deleteMap(m.id);
        if (wasCurrent) onActivate(now);
        render();
      }));

    const add = () => {
      const name = overlay.querySelector<HTMLInputElement>('#world-new-name')!.value.trim();
      if (name) void activate(createMap(name));
    };
    overlay.querySelector('#world-new-add')!.addEventListener('click', add);
    overlay.querySelector('#world-new-name')!.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') add();
    });
    overlay.querySelector('#worlds-done')!.addEventListener('click', close);
  };

  render();
  void refreshMaps().then(() => { if (overlay.isConnected) render(); });
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
