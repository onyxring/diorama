import { getSettings, saveSettings, type Engine } from '../settings';
import { keepSttConnected } from '../speech/sttSocket';
import { ensureMic, listMics, activeMicLabel, isRecordingSupported } from '../speech/recorder';

// Settings sheet: choose the speech-to-text engine and store cloud API keys (kept in
// localStorage on this device only).
const ENGINES: { id: Engine; label: string; note: string }[] = [
  { id: 'ondevice', label: 'On-device (Whisper tiny)', note: 'Offline, private. Small model — lower accuracy; heavy on iPad memory.' },
  { id: 'local', label: 'Whisper server (Odin)', note: 'Whisper large-v3-turbo on Odin. Fastest and most accurate; private, no key. Needs server/run.sh running.' },
  { id: 'groq', label: 'Groq (cloud)', note: 'Fast, accurate whisper-large-v3-turbo. Needs a Groq API key + network.' },
  { id: 'openai', label: 'OpenAI (cloud)', note: 'Accurate. Needs an OpenAI API key + network.' },
];

export function openSettings(): void {
  const s = getSettings();
  const overlay = document.createElement('div');
  overlay.className = 'sheet settings-sheet';
  overlay.innerHTML = `
    <div class="settings-panel">
      <h2>Microphone</h2>
      <label class="field-label">Input
        <select class="field-input" id="mic"><option value="">System default</option></select>
      </label>
      <div class="engine-note" id="mic-note"></div>
      <h2>Speech-to-text</h2>
      <div class="engine-list">
        ${ENGINES.map(e => `
          <label class="engine ${s.engine === e.id ? 'on' : ''}">
            <input type="radio" name="engine" value="${e.id}" ${s.engine === e.id ? 'checked' : ''}/>
            <span class="engine-label">${e.label}</span>
            <span class="engine-note">${e.note}</span>
          </label>`).join('')}
      </div>
      <label class="field-label">Groq API key
        <input class="field-input" id="groqKey" type="password" placeholder="gsk_…" value="${esc(s.groqKey)}"/>
      </label>
      <label class="field-label">OpenAI API key
        <input class="field-input" id="openaiKey" type="password" placeholder="sk-…" value="${esc(s.openaiKey)}"/>
      </label>
      <h2>Description polish</h2>
      <label class="engine ${s.polish ? 'on' : ''}" id="polish-row">
        <input type="checkbox" id="polish" ${s.polish ? 'checked' : ''}/>
        <span class="engine-label">Polish long descriptions</span>
        <span class="engine-note">Adds quotation marks and punctuation to dictated descriptions with a local LLM, without changing your words. Runs in the background — text appears immediately and refines a moment later. Local-server engine (Odin) only; names are never altered.</span>
      </label>
      <div class="settings-actions"><button class="btn" id="settings-done">Done</button></div>
    </div>`;
  document.body.appendChild(overlay);

  overlay.querySelectorAll<HTMLInputElement>('input[name="engine"]').forEach((r) =>
    r.addEventListener('change', () => {
      saveSettings({ engine: r.value as Engine });
      keepSttConnected(r.value === 'local');
      overlay.querySelectorAll('.engine').forEach((el) => el.classList.toggle('on', el.contains(r)));
    }));
  overlay.querySelector<HTMLInputElement>('#groqKey')!.addEventListener('input', (e) =>
    saveSettings({ groqKey: (e.target as HTMLInputElement).value.trim() }));
  overlay.querySelector<HTMLInputElement>('#openaiKey')!.addEventListener('input', (e) =>
    saveSettings({ openaiKey: (e.target as HTMLInputElement).value.trim() }));
  overlay.querySelector<HTMLInputElement>('#polish')!.addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    saveSettings({ polish: on });
    overlay.querySelector('#polish-row')!.classList.toggle('on', on);
  });

  const micSel = overlay.querySelector<HTMLSelectElement>('#mic')!;
  const micNote = overlay.querySelector<HTMLElement>('#mic-note')!;
  const fillMics = async () => {
    if (!isRecordingSupported()) { micNote.textContent = 'Mic capture is unavailable here.'; return; }
    const mics = await listMics().catch(() => []);
    const chosen = getSettings().micId;
    micSel.innerHTML = '<option value="">System default</option>' + mics.map((m) =>
      `<option value="${esc(m.id)}" ${m.id === chosen ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
    if (chosen && !mics.some((m) => m.id === chosen)) micSel.value = '';
    const using = activeMicLabel();
    micNote.textContent = using ? `In use: ${using}` : 'Not started yet. It starts on your first tap or press.';
  };
  micSel.addEventListener('change', async () => {
    saveSettings({ micId: micSel.value });
    micNote.textContent = 'Switching…';
    try { await ensureMic(); } catch { micNote.textContent = 'That microphone isn’t available.'; return; }
    await fillMics();
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', fillMics);
  // Opening Settings is a tap, so the mic can start now; device names appear once it has.
  ensureMic().catch(() => {}).finally(fillMics);

  const close = () => { navigator.mediaDevices?.removeEventListener?.('devicechange', fillMics); overlay.remove(); };
  overlay.querySelector('#settings-done')!.addEventListener('click', close);
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
}

function esc(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
