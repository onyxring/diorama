import './style.css';
import type { World } from './model/world';
import { openCurrent, saveCurrent, currentId, refreshMaps, onRemoteChange, onSyncStatus, onSignedOut, undo, redo, checkpoint } from './model/storage';
import { typeNames, startTypes, onTypesChange, typeShape, SHAPES } from './model/types';
import { Canvas } from './editor/canvas';
import { Panel } from './editor/panel';
import { initStatus, setStatus } from './editor/status';
import { ensureMic, isRecordingSupported } from './speech/recorder';
import { keepSttConnected } from './speech/sttSocket';
import { openSettings } from './editor/settingsView';
import { openWorlds } from './editor/worldsView';
import { openTypes } from './editor/typesView';
import { makeTypeButtons } from './editor/typeSelect';
import { getSettings, saveSettings } from './settings';
import { exporters, activeExporter, setActiveExporter } from './export';
import { canSaveFiles, linkedFile, saveAs, unlinkFile, writeLinked } from './export/linkedFile';

// Load the type library and the last-open map from this device's cache (instant, works
// offline); both then sync with the store server in the background.
await startTypes();
let world = await openCurrent();

// ── layout ───────────────────────────────────────────────────────────────────
const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <header class="toolbar">
    <span class="brand">di<span class="or">or</span>ama</span>
    <button id="worlds" class="btn worldname" title="Maps">${escapeHtml(world.name)} ▾</button>
    <button id="signin" class="btn signin" hidden title="Your sign-in expired: changes stay on this device until you sign in">Sign in</button>
    <div class="tb-spacer"></div>
    <span class="newtype-label">New:</span>
    <span id="newtype-host" class="newtype-host" title="Type for new objects"></span>
    <button id="undo" class="btn icon" title="Undo (⌘Z)">↶</button>
    <button id="redo" class="btn icon" title="Redo (⇧⌘Z)">↷</button>
    <button id="select" class="btn icon" title="Select multiple">⬚</button>
    <button id="types" class="btn" title="Types: shapes and default properties">Types</button>
    <button id="settings" class="btn icon" title="Settings">⚙</button>
    <button id="recenter" class="btn icon" title="Fit the map in view">⌖</button>
    <button id="export" class="btn">Export</button>
  </header>
  <div class="workspace">
    <main id="stage" class="stage"></main>
    <aside id="panel"></aside>
  </div>
  <div id="status" class="status"></div>
  <div id="sheet" class="sheet hidden">
    <pre id="sheet-code"></pre>
    <div class="sheet-actions">
      <select id="sheet-target" class="field-input" title="Export target"></select>
      <button id="sheet-copy" class="btn">Copy</button>
      <button id="sheet-save" class="btn" hidden title="Save to a file; it then updates whenever the map changes, while Diorama is open here">Save…</button>
      <button id="sheet-unlink" class="btn" hidden title="Stop updating this file">Unlink</button>
      <button id="sheet-close" class="btn">Close</button>
    </div>
  </div>
`;

initStatus(document.querySelector<HTMLElement>('#status')!);

const stage = document.querySelector<HTMLElement>('#stage')!;
const panelHost = document.querySelector<HTMLElement>('#panel')!;
const worldsBtn = document.querySelector<HTMLButtonElement>('#worlds')!;
const selectBtn = document.querySelector<HTMLButtonElement>('#select')!;
const newTypeHost = document.querySelector<HTMLElement>('#newtype-host')!;

const save = () => { saveCurrent(world); scheduleFileWrite(); };   // copies what changed into the map's document (model/storage)

let canvas: Canvas;                      // forward ref for the panel's parent-pick callback

const panel = new Panel(
  panelHost,
  world,
  () => { canvas.refresh(); save(); },                          // a field edit → re-render + save
  (cb) => canvas.beginPick(cb),                                 // "Choose parent" → pick on canvas
);

canvas = new Canvas(stage, world, {
  onSelect: (room) => panel.show(room),
  onMultiSelect: (rooms) => panel.showSelection(rooms),
  onChange: () => { checkpoint(); save(); checkpoint(); },   // each canvas action is its own undo step
  onMultiMode: (on) => selectBtn.classList.toggle('on', on),
});

// Another device changed the open map or the type library → redraw.
onRemoteChange(() => { canvas.refresh(); panel.refresh(); worldsBtn.textContent = `${world.name} ▾`; scheduleFileWrite(); });
onTypesChange(() => { canvas.refresh(); panel.refresh(); mountNewType(); });
const signInBtn = document.querySelector<HTMLButtonElement>('#signin')!;
signInBtn.addEventListener('click', () => {
  location.href = `https://auth.onyxring.com/login?rd=${encodeURIComponent(location.href)}`;
});
onSignedOut((out) => { signInBtn.hidden = !out; });
onSyncStatus((online) => {
  if (!online) void refreshMaps();               // a dropped connection may mean the sign-in lapsed
  worldsBtn.classList.toggle('offline', !online);
  worldsBtn.title = online ? 'Maps (synced)' : 'Maps (offline: changes stay on this device until it reconnects)';
});
void refreshMaps();

// Switch/create/delete a world → repoint the editor at it.
const activateWorld = (w: World) => {
  world = w;
  canvas.setWorld(world);
  panel.setWorld(world);
  selectBtn.classList.remove('on');                            // setWorld exits Select mode
  worldsBtn.textContent = `${world.name} ▾`;
  mountNewType();                                              // refresh type options for the new world
};

// Global default type stamped on new objects (persisted): one-touch buttons, most-used first.
const distinctTypes = (): string[] => typeNames(world);
const mountNewType = () => {
  newTypeHost.innerHTML = '';
  newTypeHost.appendChild(makeTypeButtons({
    value: getSettings().defaultType || 'object',
    types: distinctTypes(),
    usage: (t) => world.rooms.filter((r) => (r.type || 'object').toLowerCase() === t.toLowerCase()).length,
    glyph: (t) => SHAPES.find((x) => x.id === typeShape(t))!.label.split(' ')[0],
    onChange: (v) => { const t = v || 'object'; saveSettings({ defaultType: t }); canvas.setNewType(t); },
  }));
};
canvas.setNewType(getSettings().defaultType || 'object');
mountNewType();

// ── warm the mic and the speech server connection ──────────────────────────────
// iOS needs a user gesture to start the mic, so the first tap starts it (and gets the
// permission prompt out of the way before any dictation). Later taps revive it if iOS
// suspended it in the background; when it's already running this is a no-op.
keepSttConnected(getSettings().engine === 'local');
app.addEventListener('pointerdown', () => {
  if (isRecordingSupported()) ensureMic().catch(() => { /* denied: dictation reports it */ });
}, { capture: true });

// ── toolbar actions ────────────────────────────────────────────────────────────
worldsBtn.addEventListener('click', () => openWorlds(activateWorld));
selectBtn.addEventListener('click', () => {
  const on = !selectBtn.classList.contains('on');
  selectBtn.classList.toggle('on', on);
  canvas.setMultiMode(on);
});
document.querySelector('#settings')!.addEventListener('click', () => openSettings());
document.querySelector('#undo')!.addEventListener('click', () => undo());
document.querySelector('#redo')!.addEventListener('click', () => redo());
// Delete / Backspace deletes the selection (outside text boxes); ↶ brings it back.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Delete' && e.key !== 'Backspace') return;
  if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  canvas.deleteSelection();
});
// ⌘Z / ⇧⌘Z (Ctrl on other systems) undo map edits, except inside a text box, which keeps its own undo.
window.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
  const t = e.target as HTMLElement;
  if (t.closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  if (e.shiftKey) redo(); else undo();
});
document.querySelector('#types')!.addEventListener('click', () =>
  openTypes(world, distinctTypes, () => { canvas.refresh(); panel.refresh(); mountNewType(); save(); }));
document.querySelector('#recenter')!.addEventListener('click', () => canvas.recenter());

const sheet = document.querySelector<HTMLElement>('#sheet')!;
const sheetCode = document.querySelector<HTMLElement>('#sheet-code')!;
const sheetTarget = document.querySelector<HTMLSelectElement>('#sheet-target')!;
sheetTarget.innerHTML = exporters.map((x) => `<option value="${x.id}">${x.label}</option>`).join('');
sheetTarget.addEventListener('change', () => {
  setActiveExporter(sheetTarget.value);
  sheetCode.textContent = activeExporter().export(world);
  panel.refresh();                                  // type names and the "typed" switch follow the target
  void updateSaveUi();
});
document.querySelector('#export')!.addEventListener('click', () => {
  sheetTarget.value = activeExporter().id;
  sheetCode.textContent = activeExporter().export(world);
  sheet.classList.remove('hidden');
  void updateSaveUi();
});
document.querySelector('#sheet-copy')!.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(sheetCode.textContent || '');
    setStatus('Copied to clipboard', 1500);
  } catch {
    setStatus('Copy failed — long-press the text to select', 2500);
  }
});
// ── save the export to a file, kept up to date ───────────────────────────────────
const saveBtn = document.querySelector<HTMLButtonElement>('#sheet-save')!;
const unlinkBtn = document.querySelector<HTMLButtonElement>('#sheet-unlink')!;
async function updateSaveUi(): Promise<void> {
  saveBtn.hidden = !canSaveFiles;
  if (!canSaveFiles) return;
  const h = await linkedFile(currentId(), activeExporter().id);
  saveBtn.textContent = h ? `Save to ${h.name}` : 'Save…';
  unlinkBtn.hidden = !h;
}
saveBtn.addEventListener('click', async () => {
  const x = activeExporter(), text = x.export(world);
  try {
    const r = await writeLinked(currentId(), x.id, text, true);
    if (r === 'written') { setStatus(`Saved ${saveBtn.textContent!.replace(/^Save to /, '')}`, 1500); permissionNagged = false; return; }
    if (r === 'needs-permission') { setStatus('Diorama needs permission to write that file', 2500); return; }
    const base = (world.name || 'map').replace(/[^\w.-]+/g, '_');
    const name = await saveAs(currentId(), x.id, base + x.extension, x.extension, text);
    if (name) setStatus(`Saved ${name}; it updates as the map changes`, 2500);
  } catch (e) {
    setStatus(`Save failed: ${(e as Error).message}`, 3000);
  }
  void updateSaveUi();
});
unlinkBtn.addEventListener('click', async () => {
  await unlinkFile(currentId(), activeExporter().id);
  void updateSaveUi();
});

// Rewrite every linked export of the open map shortly after it changes.
let fileTimer: number | undefined;
let permissionNagged = false;
function scheduleFileWrite(): void {
  if (!canSaveFiles) return;
  clearTimeout(fileTimer);
  fileTimer = window.setTimeout(async () => {
    for (const x of exporters) {
      try {
        const r = await writeLinked(currentId(), x.id, x.export(world), false);
        if (r === 'needs-permission' && !permissionNagged) {
          permissionNagged = true;
          setStatus('Export → Save to resume updating your saved file', 4000);
        }
      } catch (e) {
        setStatus(`Couldn't update the saved file: ${(e as Error).message}`, 3000);
      }
    }
  }, 1000);
}
scheduleFileWrite();

document.querySelector('#sheet-close')!.addEventListener('click', () => sheet.classList.add('hidden'));

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ── PWA service worker ──────────────────────────────────────────────────────────
import { registerSW } from 'virtual:pwa-register';
registerSW({ immediate: true });
