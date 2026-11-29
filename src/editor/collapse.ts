// Which collapsible parts of the panel are collapsed, remembered on this device. Ids are
// names, not objects: collapsing the "Exits" section collapses it on every object.

const KEY = 'diorama.collapsed';
const collapsed = new Set<string>(read());

function read(): string[] {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}

export function isCollapsed(id: string): boolean { return collapsed.has(id.toLowerCase()); }

export function setCollapsed(id: string, on: boolean): void {
  if (on) collapsed.add(id.toLowerCase()); else collapsed.delete(id.toLowerCase());
  localStorage.setItem(KEY, JSON.stringify([...collapsed]));
}

/** A titled block whose body a tap on the title hides or shows. */
export function collapsible(id: string, title: string, body: HTMLElement[]): HTMLElement {
  const block = document.createElement('div');
  block.className = 'panel-block';
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'block-head';
  const inner = document.createElement('div');
  inner.className = 'block-body';
  inner.append(...body);
  const sync = () => {
    const c = isCollapsed(id);
    head.textContent = `${c ? '▸' : '▾'} ${title}`;
    inner.hidden = c;
  };
  head.addEventListener('click', () => { setCollapsed(id, !isCollapsed(id)); sync(); });
  sync();
  block.append(head, inner);
  return block;
}
