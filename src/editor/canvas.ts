import type { World, Room, Direction } from '../model/world';
import type { Shape } from '../model/types';
import { shapeOf, applyTypeDefaults, typeNames, typeShape, typeDef, SHAPES } from '../model/types';
import { createRoom, connect, disconnect, snap, GRID, setShortName, printedName, regenerateObjectName, deleteRoom } from '../model/world';
import { DIR_KEY, DIRECTIONS } from '../model/stdlib';
import { beginDictation, endDictation } from '../speech/dictate';
import { setStatus } from './status';

const NS = 'http://www.w3.org/2000/svg';
const ROOM_W = 120;
const ROOM_H = 80;
const PORT_R = 9;
const TAP_SLOP = 6;                 // px of movement before a tap becomes a drag
const DOUBLE_MS = 350;              // second press within this of a tap = double-tap
const DOUBLE_SLOP = 24;             // px between the two taps of a double-tap
const HOLD_MS = 450;                // press this long = hold
const DOUBLE_HOLD_MS = 200;         // second press of a double-tap held this long = create + dictate
const CONN_HIT = 14;               // px tolerance for tapping a connection line

const DIRS8: Direction[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
const FRAC: Partial<Record<Direction, [number, number]>> = {
  n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5], nw: [0, 0],
};

const EXIT_WORDS: Partial<Record<Direction, string>> = { u: 'up', d: 'down', in: 'in', out: 'out' };
const EXIT_LABEL_GAP = 22;           // px along the line from the shape's edge to an up/down/in/out label
const EXIT_LABEL_SIDE = 12;          // px off to the line's side, so the label doesn't sit on it

interface Pt { x: number; y: number; }
interface Box { x: number; y: number; w: number; h: number; }

// Every object occupies a ROOM_W × ROOM_H cell at (x, y). A box fills the cell with its label
// inside; the small shapes sit at the cell's center with the label to their right.
const SHAPE_SIZE: Record<Exclude<Shape, 'box'>, number> = { dot: 28, square: 20, diamond: 30 };
const HANDLE_MIN = 56;              // small shapes spread their direction ports over at least this
const LABEL_GAP = 6;
const MIN_ZOOM = 0.25, MAX_ZOOM = 3;
const FIT_PAD = 40;                 // screen px kept clear around the map when fitting
const FIT_MAX_ZOOM = 1.5;           // fitting never blows a small map up past this
const DEL_R = 11;                   // the red × that deletes the selection
const DEL_OFFSET = 20;              // its distance out from the corner, clear of the ne handle

type Act =
  | { k: 'room'; id: string; gx: number; gy: number; ox: number; oy: number; sx: number; sy: number; pid: number; moved: boolean;
      group?: { r: Room; ox: number; oy: number }[] }   // set when dragging one of several selected objects
  | { k: 'connect'; from: string; dir: Direction; pid: number; moved: boolean }
  | { k: 'conn'; a: string; b: string; pid: number; moved: boolean }
  | { k: 'empty'; wx: number; wy: number; sx: number; sy: number; pid: number; moved: boolean; dbl?: boolean }
  | { k: 'dictate'; id: string; pid: number }
  | { k: 'pan1'; lx: number; ly: number; pid: number }
  | { k: 'marquee'; x0: number; y0: number; x1: number; y1: number; sx: number; sy: number; pid: number; moved: boolean };

export interface CanvasHandlers {
  onSelect(room: Room | null): void;
  onMultiSelect(rooms: Room[]): void;
  onChange(): void;
  onMultiMode?(on: boolean): void;     // multi-select started or ended by shift-click
}

export class Canvas {
  private svg: SVGSVGElement;
  private panX = 0;
  private panY = 0;
  private zoom = 1;                    // screen px per world unit
  private pinch = { dist: 0, zoom: 1 };
  private selectedId: string | null = null;
  private ghost: { from: Pt; to: Pt } | null = null;

  private pointers = new Map<number, Pt>();
  private act: Act | null = null;
  private panning = false;             // two-finger
  private panLast: Pt = { x: 0, y: 0 };
  private lpTimer: number | undefined; // press-and-hold-on-empty timer
  private lpAt = 0;                    // when that press began (event timeStamp)
  private lastTap: { t: number; x: number; y: number } | null = null;   // last tap on empty canvas
  private menu: HTMLElement | null = null;                                 // the hold-to-create type menu

  private multi = false;               // "Select" (multi-select) mode
  private multiSel = new Set<string>();
  private shiftMulti = false;          // multi-select was started by shift-click (a plain click ends it)
  private pick: ((room: Room) => void) | null = null;  // parent-pick mode (from the panel)
  private newType = 'object';          // type stamped on newly-created objects

  constructor(private host: HTMLElement, private world: World, private h: CanvasHandlers) {
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.setAttribute('class', 'diorama-canvas');
    this.host.appendChild(this.svg);

    this.svg.addEventListener('pointerdown', (e) => this.onDown(e));
    this.svg.addEventListener('pointermove', (e) => this.onMove(e));
    this.svg.addEventListener('pointerup', (e) => this.onUp(e));
    this.svg.addEventListener('pointercancel', (e) => this.onUp(e));
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.cancelGesture()) e.preventDefault(); });
    // Wheel (and a trackpad pinch, which arrives as a ctrl-wheel) zooms around the pointer.
    this.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const k = e.ctrlKey ? 0.01 : 0.0015;
      this.zoomAt(e.clientX, e.clientY, this.zoom * Math.exp(-e.deltaY * k));
    }, { passive: false });

    this.recenter();
  }

  get selected(): Room | null { return this.world.rooms.find(r => r.id === this.selectedId) ?? null; }
  setWorld(w: World) { this.world = w; this.selectedId = null; this.multi = false; this.multiSel.clear(); this.pick = null; this.recenter(); }
  refresh() { this.render(); }
  clearSelection() { this.selectedId = null; this.multiSel.clear(); this.render(); }
  setNewType(t: string) { this.newType = t.trim() || 'object'; }

  select(room: Room | null) {
    this.selectedId = room?.id ?? null;
    this.render();
    this.h.onSelect(this.selected);
  }

  /** Toggle "Select" mode — taps add/remove objects; the panel shows a bulk editor. */
  setMultiMode(on: boolean) {
    this.multi = on;
    this.shiftMulti = false;
    this.multiSel.clear();
    this.selectedId = null;
    this.pick = null;
    this.render();
    if (on) { setStatus('Select mode — tap objects to choose them', 2200); this.h.onMultiSelect([]); }
    else this.h.onSelect(null);
  }

  /** Enter parent-pick mode: the next object tapped is passed to `cb`. */
  beginPick(cb: (room: Room) => void) {
    this.pick = cb;
    setStatus('Tap an object to set as its parent (tap empty to cancel)');
  }
  private endPick() { this.pick = null; setStatus(null); }
  /** Escape mid-drag: put dragged objects back where they started and drop the gesture, so
   *  releasing the pointer does nothing. Returns false when there was nothing to cancel. */
  private cancelGesture(): boolean {
    const a = this.act;
    if (!a || a.k === 'dictate') return false;
    if (a.k === 'room' && a.moved) {
      if (a.group) for (const g of a.group) { g.r.x = g.ox; g.r.y = g.oy; }
      else { const r = this.world.rooms.find((x) => x.id === a.id); if (r) { r.x = a.ox; r.y = a.oy; } }
    }
    this.clearLp();
    this.act = null;
    this.ghost = null;
    this.render();
    return true;
  }
  private endShiftMulti() {
    this.multi = false; this.shiftMulti = false; this.multiSel.clear();
    this.h.onMultiMode?.(false);
  }
  private multiRooms(): Room[] { return this.world.rooms.filter(r => this.multiSel.has(r.id)); }
  private isSelected(id: string): boolean { return this.multi ? this.multiSel.has(id) : id === this.selectedId; }

  /** Fit every object (with its outside label) in view, centered; empty maps center at 100%. */
  recenter() {
    const rect = this.host.getBoundingClientRect();
    if (this.world.rooms.length === 0) {
      this.zoom = 1;
      this.panX = rect.width / 2; this.panY = rect.height / 2;
    } else {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const r of this.world.rooms) {
        for (const b of [{ x: r.x, y: r.y, w: ROOM_W, h: ROOM_H }, ...this.hitBoxes(r)]) {
          x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
          x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
        }
      }
      const pad = FIT_PAD * 2;
      const z = Math.min((rect.width - pad) / (x1 - x0), (rect.height - pad) / (y1 - y0));
      this.zoom = Math.min(FIT_MAX_ZOOM, Math.max(MIN_ZOOM, z));
      this.panX = rect.width / 2 - ((x0 + x1) / 2) * this.zoom;
      this.panY = rect.height / 2 - ((y0 + y1) / 2) * this.zoom;
    }
    this.render();
  }

  // ── coordinate transforms ───────────────────────────────────────────────────
  private toWorld(clientX: number, clientY: number): Pt {
    const r = this.svg.getBoundingClientRect();
    return { x: (clientX - r.left - this.panX) / this.zoom, y: (clientY - r.top - this.panY) / this.zoom };
  }
  /** Zoom to `z`, keeping the world point under (clientX, clientY) where it is on screen. */
  private zoomAt(clientX: number, clientY: number, z: number) {
    z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    const w = this.toWorld(clientX, clientY);
    const r = this.svg.getBoundingClientRect();
    this.zoom = z;
    this.panX = clientX - r.left - w.x * z;
    this.panY = clientY - r.top - w.y * z;
    this.render();
  }
  private spread(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }
  private shape(r: Room): Shape { return shapeOf(r); }
  /** The drawn body of an object. */
  private body(r: Room): Box {
    const sh = this.shape(r);
    if (sh === 'box') return { x: r.x, y: r.y, w: ROOM_W, h: ROOM_H };
    const n = SHAPE_SIZE[sh], c = center(r);
    return { x: c.x - n / 2, y: c.y - n / 2, w: n, h: n };
  }
  /** Where an exit in direction `dir` meets the object's outline (its center if undirected). */
  private portPoint(room: Room, dir?: Direction): Pt {
    const f = dir && FRAC[dir];
    if (!f) return center(room);
    return outlinePoint(this.shape(room), this.body(room), f);
  }
  /** Where an exit line meets each object: a compass exit at its port; any other (up, down, in,
   *  out, or none) where the shape's edge faces the other object. */
  private exitEnds(c: { a: Room; b: Room; ad?: Direction; bd?: Direction }): { a: Pt; b: Pt } {
    const end = (r: Room, d: Direction | undefined, other: Pt): Pt => {
      if (d && FRAC[d]) return this.portPoint(r, d);
      const bx = this.body(r), ctr = center(r);
      const dx = other.x - ctr.x, dy = other.y - ctr.y;
      if (!dx && !dy) return ctr;
      const t = Math.min(dx ? bx.w / 2 / Math.abs(dx) : Infinity, dy ? bx.h / 2 / Math.abs(dy) : Infinity);
      return outlinePoint(this.shape(r), bx, [0.5 + dx * t / bx.w, 0.5 + dy * t / bx.h]);
    };
    const ca = c.ad && FRAC[c.ad] ? this.portPoint(c.a, c.ad) : center(c.a);
    const cb = c.bd && FRAC[c.bd] ? this.portPoint(c.b, c.bd) : center(c.b);
    return { a: end(c.a, c.ad, cb), b: end(c.b, c.bd, ca) };
  }
  /** Where the direction port handle sits (spread out around small shapes, so it's tappable). */
  private handlePoint(room: Room, dir: Direction): Pt {
    const b = this.body(room), f = FRAC[dir]!;
    if (this.shape(room) === 'box') return { x: b.x + f[0] * b.w, y: b.y + f[1] * b.h };
    const n = Math.max(HANDLE_MIN, b.w), c = center(room);
    return { x: c.x + (f[0] - 0.5) * n, y: c.y + (f[1] - 0.5) * n };
  }
  /** Where the delete × sits: out from the selected object's top-right corner. */
  private delPoint(r: Room): Pt {
    const b = this.body(r);
    if (this.shape(r) === 'box') return { x: b.x + b.w + DEL_OFFSET, y: b.y - DEL_OFFSET };
    const c = center(r), h = Math.max(HANDLE_MIN, b.w) / 2;
    return { x: c.x + h + DEL_OFFSET, y: c.y - h - DEL_OFFSET };
  }
  /** The objects the × deletes, and the one it's drawn beside. */
  private delTarget(): { rooms: Room[]; at: Room } | null {
    if (this.pick) return null;
    const rooms = this.multi ? this.multiRooms() : (this.selected ? [this.selected] : []);
    return rooms.length ? { rooms, at: this.multi ? rooms[rooms.length - 1] : rooms[0] } : null;
  }
  /** Delete the selection at once; ↶ brings it back. */
  deleteSelection() {
    const t = this.delTarget();
    if (!t) return;
    for (const r of t.rooms) deleteRoom(this.world, r.id);
    this.selectedId = null;
    this.multiSel.clear();
    this.render();
    if (this.multi) this.h.onMultiSelect([]); else this.h.onSelect(null);
    this.h.onChange();
    setStatus(`Deleted ${t.rooms.length > 1 ? `${t.rooms.length} objects` : 'object'}, ↶ to undo`, 2500);
  }

  /** The tappable area: the body, plus the label for shapes that put it outside. */
  private hitBoxes(r: Room): Box[] {
    const b = this.body(r);
    if (this.shape(r) === 'box') return [b];
    const lines = wrapLabel(printedName(r));
    const w = Math.max(0, ...lines.map(textWidth));
    const h = lines.length * LINE_H;
    return [b, { x: b.x + b.w + LABEL_GAP, y: b.y + b.h / 2 - h / 2, w, h }];
  }
  private hits(r: Room, w: Pt): boolean {
    return this.hitBoxes(r).some((b) => w.x >= b.x && w.x <= b.x + b.w && w.y >= b.y && w.y <= b.y + b.h);
  }
  private roomAt(w: Pt): Room | undefined {
    for (let i = this.world.rooms.length - 1; i >= 0; i--) {
      const r = this.world.rooms[i];
      if (this.hits(r, w)) return r;
    }
    return undefined;
  }
  /** Does the object (or its type) define this property? Direction handles depend on it. */
  private defines(r: Room, key: string): boolean {
    return r.properties.some((p) => p.key === key)
      || !!typeDef(r.type || 'object')?.properties.some((p) => p.key === key);
  }
  /** The compass directions this object has exit properties for. */
  private dirsOf(r: Room): Direction[] { return DIRS8.filter((d) => this.defines(r, DIR_KEY[d])); }

  /** Every exit line: one per pair of objects joined by direction properties (or an undirected
   *  exit), drawn from each end's direction when it has one. */
  private connections(): { a: Room; b: Room; ad?: Direction; bd?: Direction }[] {
    const byId = new Map(this.world.rooms.map((r) => [r.id, r]));
    const dirTo = (r: Room, id: string) => DIRECTIONS.find((d) => r.properties.some((p) => p.key === DIR_KEY[d] && p.value === id));
    const out: { a: Room; b: Room; ad?: Direction; bd?: Direction }[] = [];
    const seen = new Set<string>();
    for (const r of this.world.rooms) {
      const targets = [
        ...r.properties.filter((p) => DIRECTIONS.some((d) => DIR_KEY[d] === p.key)).map((p) => p.value),
        ...r.exits.map((e) => e.to),
      ];
      for (const t of targets) {
        const to = typeof t === 'string' ? byId.get(t) : undefined;
        if (!to || to === r) continue;
        const key = [r.id, to.id].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ a: r, b: to, ad: dirTo(r, to.id), bd: dirTo(to, r.id) });
      }
    }
    return out;
  }

  private portAt(w: Pt): Direction | null {
    const sel = this.selected;
    if (!sel) return null;
    for (const d of this.dirsOf(sel)) {
      const p = this.handlePoint(sel, d);
      if (Math.hypot(w.x - p.x, w.y - p.y) <= PORT_R + 6) return d;
    }
    return null;
  }
  private connAt(w: Pt): { a: string; b: string } | null {
    for (const c of this.connections()) {
      const { a, b } = this.exitEnds(c);
      if (distToSegment(w, a, b) <= CONN_HIT) return { a: c.a.id, b: c.b.id };
    }
    return null;
  }

  // ── pointer handling ────────────────────────────────────────────────────────
  private onDown(e: PointerEvent) {
    if (this.menu) { this.closeMenu(); return; }   // a tap away from the type menu dismisses it
    try { this.svg.setPointerCapture(e.pointerId); } catch { /* not an active pointer (synthetic) */ }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.pointers.size >= 2) {           // second finger → pan; abandon any 1-finger gesture
      this.clearLp();
      this.act = null; this.ghost = null; this.panning = true; this.panLast = this.centroid();
      this.pinch = { dist: this.spread(), zoom: this.zoom };
      this.render();
      return;
    }

    const plain = !this.multi && !this.pick;    // ports/connect/create/dictate only in normal mode
    const w = this.toWorld(e.clientX, e.clientY);
    const dt = this.delTarget();
    if (dt) {
      const d = this.delPoint(dt.at);
      if (Math.hypot(w.x - d.x, w.y - d.y) <= DEL_R + 6) { this.deleteSelection(); return; }
    }
    const dir = plain ? this.portAt(w) : null;
    if (dir && this.selectedId) {
      this.act = { k: 'connect', from: this.selectedId, dir, pid: e.pointerId, moved: false };
      const p = this.handlePoint(this.selected!, dir);
      this.ghost = { from: p, to: p };
      return;
    }
    const room = this.roomAt(w);
    if (room) {
      this.act = { k: 'room', id: room.id, gx: w.x - room.x, gy: w.y - room.y, ox: room.x, oy: room.y, sx: e.clientX, sy: e.clientY, pid: e.pointerId, moved: false };
      if (this.multi && this.multiSel.has(room.id) && this.multiSel.size > 1) {
        this.act.group = this.multiRooms().map((r) => ({ r, ox: r.x, oy: r.y }));
      }
      // press-and-hold on a room → (re)name it by voice; a drag cancels this and moves it
      if (plain) { this.lpAt = e.timeStamp; this.lpTimer = window.setTimeout(() => this.onLongPress(e.pointerId), HOLD_MS); }
      return;
    }
    const conn = plain ? this.connAt(w) : null;
    if (conn) { this.act = { k: 'conn', a: conn.a, b: conn.b, pid: e.pointerId, moved: false }; return; }
    // In Select mode, or with shift held, a drag on empty canvas draws a box selecting what it touches.
    if (!this.pick && (this.multi || e.shiftKey)) {
      this.act = { k: 'marquee', x0: w.x, y0: w.y, x1: w.x, y1: w.y, sx: e.clientX, sy: e.clientY, pid: e.pointerId, moved: false };
      return;
    }
    // On empty canvas: hold → type menu; double-tap → create; double-tap and hold → create + dictate.
    const lt = this.lastTap;
    const dbl = plain && !!lt && e.timeStamp - lt.t < DOUBLE_MS && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < DOUBLE_SLOP;
    this.lastTap = null;
    this.act = { k: 'empty', wx: w.x, wy: w.y, sx: e.clientX, sy: e.clientY, pid: e.pointerId, moved: false, dbl };
    if (plain) {
      this.lpAt = e.timeStamp;
      this.lpTimer = dbl ? window.setTimeout(() => this.onLongPress(e.pointerId), DOUBLE_HOLD_MS)
                         : window.setTimeout(() => this.openTypeMenu(e.pointerId, e.clientX, e.clientY), HOLD_MS);
    }
  }

  private onMove(e: PointerEvent) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.panning) {                       // two fingers: pan with the midpoint, pinch to zoom
      const c = this.centroid();
      this.panX += c.x - this.panLast.x; this.panY += c.y - this.panLast.y;
      this.panLast = c;
      const d = this.spread();
      if (this.pinch.dist > 20 && d > 0) this.zoomAt(c.x, c.y, this.pinch.zoom * d / this.pinch.dist);
      else this.render();
      return;
    }
    const a = this.act;
    if (!a || a.pid !== e.pointerId) return;
    const w = this.toWorld(e.clientX, e.clientY);

    if (a.k === 'room') {
      if (!a.moved && Math.hypot(e.clientX - a.sx, e.clientY - a.sy) < TAP_SLOP) return;
      a.moved = true;
      this.clearLp();                                     // a drag, not a hold → don't dictate
      if (a.group) {
        const dx = w.x - a.gx - a.ox, dy = w.y - a.gy - a.oy;
        for (const g of a.group) { g.r.x = g.ox + dx; g.r.y = g.oy + dy; }
        this.render();
      } else {
        const r = this.world.rooms.find(x => x.id === a.id);
        if (r) { r.x = w.x - a.gx; r.y = w.y - a.gy; this.render(); }
      }
    } else if (a.k === 'connect') {
      a.moved = true; if (this.ghost) { this.ghost.to = w; this.render(); }
    } else if (a.k === 'empty') {
      if (!a.moved && Math.hypot(e.clientX - a.sx, e.clientY - a.sy) < TAP_SLOP) return;
      this.clearLp();                                                            // a drag, not a hold
      this.act = { k: 'pan1', lx: e.clientX, ly: e.clientY, pid: e.pointerId };  // empty drag → pan
    } else if (a.k === 'marquee') {
      if (!a.moved && Math.hypot(e.clientX - a.sx, e.clientY - a.sy) < TAP_SLOP) return;
      a.moved = true; a.x1 = w.x; a.y1 = w.y; this.render();
    } else if (a.k === 'pan1') {
      this.panX += e.clientX - a.lx; this.panY += e.clientY - a.ly;
      a.lx = e.clientX; a.ly = e.clientY; this.render();
    }
  }

  private onUp(e: PointerEvent) {
    const world = this.toWorld(e.clientX, e.clientY);
    this.pointers.delete(e.pointerId);
    try { this.svg.releasePointerCapture?.(e.pointerId); } catch { /* already released */ }
    this.clearLp();

    if (this.panning) {
      if (this.pointers.size < 2) { this.panning = false; this.act = null; }
      else { this.panLast = this.centroid(); this.pinch = { dist: this.spread(), zoom: this.zoom }; }
      return;
    }
    const a = this.act;
    if (!a || a.pid !== e.pointerId) { if (this.pointers.size === 0) this.act = null; return; }
    this.act = null;

    switch (a.k) {
      case 'room': {
        const r = this.world.rooms.find(x => x.id === a.id);
        if (a.moved) {
          // Dropped onto another object → parent it and snap BACK to where it started (don't
          // leave it covering the parent). Otherwise settle at the dragged-to grid cell.
          if (a.group) {
            // Snap the whole group by the dragged object's offset, so it keeps its arrangement.
            const lead = a.group.find((g) => g.r.id === a.id)!.r;
            const sx = snap(lead.x) - lead.x, sy = snap(lead.y) - lead.y;
            for (const g of a.group) { g.r.x += sx; g.r.y += sy; }
          } else if (r) {
            r.x = snap(r.x); r.y = snap(r.y);
            if (this.applyDropParent(r)) { r.x = a.ox; r.y = a.oy; }
          }
          this.h.onChange();
          if (!this.multi && !this.pick) this.select(r ?? null);   // a moved object gains focus
          else this.render();
        } else if (this.pick) {
          if (r) this.pick(r);
          this.endPick();
        } else if (e.shiftKey && !this.multi) {                 // shift-click starts a multi-selection
          this.multi = true; this.shiftMulti = true;
          this.multiSel.clear();
          if (this.selectedId && this.selectedId !== a.id) this.multiSel.add(this.selectedId);
          this.multiSel.add(a.id);
          this.selectedId = null;
          this.h.onMultiMode?.(true);
          this.render(); this.h.onMultiSelect(this.multiRooms());
        } else if (this.multi && (e.shiftKey || !this.shiftMulti)) {
          if (this.multiSel.has(a.id)) this.multiSel.delete(a.id); else this.multiSel.add(a.id);
          this.render(); this.h.onMultiSelect(this.multiRooms());
        } else {
          if (this.multi) this.endShiftMulti();                  // a plain click ends a shift-selection
          this.select(r ?? null);
        }
        break;
      }
      case 'connect': {
        const target = this.roomAt(world);
        this.ghost = null;
        if (target && target.id !== a.from) {
          connect(this.world, a.from, target.id, a.dir, (r, key) => this.defines(r, key));
          this.h.onChange(); this.h.onSelect(this.selected ?? null);
        }
        this.render();
        break;
      }
      case 'conn':
        if (!a.moved) { disconnect(this.world, a.a, a.b); this.render(); this.h.onChange(); }
        break;
      case 'empty':
        if (!a.moved) {
          if (this.pick) this.endPick();                          // tap empty → cancel parent pick
          else if (this.multi && this.shiftMulti) { this.endShiftMulti(); this.select(null); }
          else if (this.multi) { this.multiSel.clear(); this.render(); this.h.onMultiSelect([]); }
          else if (!a.dbl) {                                       // tap empty → deselect
            this.lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
            this.select(null);
          }
          else this.select(this.createAt(a.wx, a.wy, this.newType));   // double-tap → create, no dictation
        }
        break;
      case 'marquee': {
        if (!a.moved) {                                           // a tap, as on empty canvas
          if (this.multi && this.shiftMulti) { this.endShiftMulti(); this.select(null); }
          else if (this.multi) { this.multiSel.clear(); this.render(); this.h.onMultiSelect([]); }
          else this.select(null);
          break;
        }
        const x = Math.min(a.x0, a.x1), y = Math.min(a.y0, a.y1), w = Math.abs(a.x1 - a.x0), h = Math.abs(a.y1 - a.y0);
        const hits = this.world.rooms.filter((r) => {
          const b = this.body(r);
          return b.x < x + w && b.x + b.w > x && b.y < y + h && b.y + b.h > y;
        });
        if (!this.multi) {                                        // shift-drag starts a multi-selection
          this.multi = true; this.shiftMulti = true;
          this.multiSel.clear();
          if (this.selectedId) this.multiSel.add(this.selectedId);
          this.selectedId = null;
          this.h.onMultiMode?.(true);
        }
        for (const r of hits) this.multiSel.add(r.id);
        this.render(); this.h.onMultiSelect(this.multiRooms());
        break;
      }
      case 'dictate':
        void this.finishDictate(a.id);             // release ends the name dictation
        break;
      case 'pan1':
        this.render();
        break;
    }
  }

  // ── press-and-hold to name by voice ──────────────────────────────────────────
  // On empty space: create a room here first. On an existing room: name that one.
  // Either way we then capture the printed (short) name; the Beguile id is re-derived.
  private onLongPress(pid: number) {
    const a = this.act;
    if (!a || a.pid !== pid) return;
    let id: string;
    if (a.k === 'empty') {
      id = this.createAt(a.wx, a.wy, this.newType).id;
    } else if (a.k === 'room') {
      id = a.id;
    } else return;
    this.selectedId = id;
    this.act = { k: 'dictate', id, pid };
    this.render();
    this.h.onSelect(this.world.rooms.find(r => r.id === id) ?? null);   // show it in the panel
    void beginDictation('Listening… name the object', this.lpAt);   // include speech from the press itself
  }
  // Canvas dictation replaces the whole name and re-derives the object name from it.
  private async finishDictate(id: string) {
    const text = await endDictation(true);        // names drop trailing punctuation
    const r = this.world.rooms.find((x) => x.id === id);
    if (r && text) {
      setShortName(this.world, r, text);
      regenerateObjectName(this.world, r);
      this.render(); this.h.onChange(); this.h.onSelect(r);
    }
  }

  private createAt(wx: number, wy: number, type: string): Room {
    const r = createRoom(snap(wx - ROOM_W / 2), snap(wy - ROOM_H / 2), type);
    applyTypeDefaults(r);
    this.world.rooms.push(r);
    this.h.onChange();
    return r;
  }

  // ── hold on empty canvas → choose a type to create ────────────────────────────
  private openTypeMenu(pid: number, clientX: number, clientY: number) {
    const a = this.act;
    if (!a || a.pid !== pid || a.k !== 'empty') return;
    this.act = null;
    this.closeMenu();
    const { wx, wy } = a;
    const host = this.host.getBoundingClientRect();
    const menu = document.createElement('div');
    menu.className = 'type-menu';
    for (const t of typeNames(this.world)) {
      const b = document.createElement('button');
      b.type = 'button';
      const glyph = SHAPES.find((x) => x.id === typeShape(t))!.label.split(' ')[0];
      b.innerHTML = `<span class="type-menu-glyph">${glyph}</span>`;
      b.append(t);
      b.addEventListener('click', () => { this.closeMenu(); this.select(this.createAt(wx, wy, t)); });
      menu.appendChild(b);
    }
    menu.style.left = `${Math.min(clientX - host.left, host.width - 180)}px`;
    menu.style.top = `${Math.min(clientY - host.top, host.height - 40 * menu.childElementCount - 16)}px`;
    menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.host.appendChild(menu);
    this.menu = menu;
  }
  private closeMenu() { this.menu?.remove(); this.menu = null; }
  private clearLp() { if (this.lpTimer !== undefined) { clearTimeout(this.lpTimer); this.lpTimer = undefined; } }

  // A room dropped so its center lands on another object becomes that object's child.
  // Returns true if a parent was set (so the caller can snap it back off the parent).
  private applyDropParent(r: Room): boolean {
    const c = center(r);
    for (let i = this.world.rooms.length - 1; i >= 0; i--) {
      const o = this.world.rooms[i];
      if (o.id === r.id) continue;
      if (this.hits(o, c)) {
        if (this.wouldCycle(r, o)) return false;       // ignore drops that would loop the hierarchy
        r.parent = o.id;
        return true;
      }
    }
    return false;
  }
  // True if making `target` the parent of `r` would create a cycle (target descends from r).
  private wouldCycle(r: Room, target: Room): boolean {
    let cur: Room | undefined = target;
    while (cur) { if (cur.id === r.id) return true; cur = this.world.rooms.find(x => x.id === cur!.parent); }
    return false;
  }

  private centroid(): Pt {
    let x = 0, y = 0;
    for (const p of this.pointers.values()) { x += p.x; y += p.y; }
    const n = this.pointers.size || 1;
    return { x: x / n, y: y / n };
  }

  private shapeSvg(r: Room): string {
    const sh = this.shape(r), b = this.body(r), c = center(r), label = printedName(r);
    if (sh === 'box') {
      return `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10"/>${labelSvg(label, c.x, c.y)}`;
    }
    const body = sh === 'dot' ? `<circle cx="${c.x}" cy="${c.y}" r="${b.w / 2}"/>`
      : sh === 'square' ? `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="3"/>`
      : `<polygon points="${c.x},${b.y} ${b.x + b.w},${c.y} ${c.x},${b.y + b.h} ${b.x},${c.y}"/>`;
    return body + labelSvg(label, b.x + b.w + LABEL_GAP, c.y, 'start');
  }

  // ── render ──────────────────────────────────────────────────────────────────
  render() {
    const g = GRID * this.zoom;
    const px = ((this.panX % g) + g) % g;
    const py = ((this.panY % g) + g) % g;
    let s = `
      <defs>
        <pattern id="grid" width="${g}" height="${g}" patternUnits="userSpaceOnUse"
                 patternTransform="translate(${px} ${py})">
          <path d="M ${g} 0 L 0 0 0 ${g}" class="grid-line" fill="none"/>
        </pattern>
      </defs>
      <rect class="grid-bg" width="100%" height="100%" fill="url(#grid)"/>
      <g transform="translate(${this.panX} ${this.panY}) scale(${this.zoom})">`;

    // exits
    // exits: compass ones from their port; up/down/in/out dashed, leaving the shape's edge
    // toward the other end, with a small label by each end saying which way it goes.
    const labels: string[] = [];
    for (const c of this.connections()) {
      const { a, b } = this.exitEnds(c);
      const vert = (!!c.ad && !FRAC[c.ad]) || (!!c.bd && !FRAC[c.bd]);
      s += `<line class="exit${vert ? ' exit-vert' : ''}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`;
      for (const [d, p, q] of [[c.ad, a, b], [c.bd, b, a]] as const) {
        if (!d || FRAC[d]) continue;
        const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        const ux = (q.x - p.x) / len, uy = (q.y - p.y) / len;   // along the line, then off to its side
        const x = p.x + ux * EXIT_LABEL_GAP - uy * EXIT_LABEL_SIDE, y = p.y + uy * EXIT_LABEL_GAP + ux * EXIT_LABEL_SIDE;
        labels.push(`<text class="exit-label" x="${x}" y="${y}">${EXIT_WORDS[d] ?? d}</text>`);
      }
    }
    if (this.act?.k === 'marquee' && this.act.moved) {
      const m = this.act;
      s += `<rect class="marquee" x="${Math.min(m.x0, m.x1)}" y="${Math.min(m.y0, m.y1)}" width="${Math.abs(m.x1 - m.x0)}" height="${Math.abs(m.y1 - m.y0)}"/>`;
    }
    if (this.ghost) s += `<line class="ghost" x1="${this.ghost.from.x}" y1="${this.ghost.from.y}" x2="${this.ghost.to.x}" y2="${this.ghost.to.y}"/>`;

    // parent → child links (dotted, light blue)
    for (const r of this.world.rooms) {
      if (!r.parent) continue;
      const p = this.world.rooms.find(x => x.id === r.parent);
      if (!p) continue;
      const a = center(r), b = center(p);
      s += `<line class="parent-link" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`;
    }

    // rooms
    for (const r of this.world.rooms) {
      const cls = 'room' + (this.isSelected(r.id) ? ' selected' : '');
      s += `<g class="${cls} shape-${this.shape(r)}">${this.shapeSvg(r)}</g>`;
    }
    s += labels.join('');
    // direction ports on the selected room (normal mode only)
    const sel = !this.multi && !this.pick ? this.selected : null;
    const dt = this.delTarget();
    if (dt) {
      const d = this.delPoint(dt.at);
      s += `<g class="del-btn"><circle cx="${d.x}" cy="${d.y}" r="${DEL_R}"/>`
        + `<path d="M ${d.x - 4} ${d.y - 4} L ${d.x + 4} ${d.y + 4} M ${d.x + 4} ${d.y - 4} L ${d.x - 4} ${d.y + 4}"/></g>`;
    }
    if (sel) for (const d of this.dirsOf(sel)) { const p = this.handlePoint(sel, d); s += `<circle class="port" cx="${p.x}" cy="${p.y}" r="${PORT_R}"/>`; }

    s += `</g>`;
    this.svg.innerHTML = s;
  }
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
// Room labels wrap to the box: words are measured with the label's font and broken into
// lines that fit, a word too long for a line is split, and past MAX_LINES the last line ends
// in an ellipsis. The block is centered vertically on the box.
const LABEL_FONT = '14px system-ui, -apple-system, sans-serif';
const LABEL_W = ROOM_W - 16;
const LINE_H = 17;
const MAX_LINES = 4;
let measureCtx: CanvasRenderingContext2D | null = null;
const wrapCache = new Map<string, string[]>();

function textWidth(t: string): number {
  if (!measureCtx) { measureCtx = document.createElement('canvas').getContext('2d')!; measureCtx.font = LABEL_FONT; }
  return measureCtx.measureText(t).width;
}

function wrapLabel(text: string): string[] {
  const hit = wrapCache.get(text);
  if (hit) return hit;
  const lines: string[] = [];
  let line = '';
  const push = (w: string) => {
    const next = line ? `${line} ${w}` : w;
    if (textWidth(next) <= LABEL_W) { line = next; return; }
    if (line) lines.push(line);
    line = '';
    while (textWidth(w) > LABEL_W) {          // a single word wider than the box
      let n = w.length - 1;
      while (n > 1 && textWidth(w.slice(0, n)) > LABEL_W) n--;
      lines.push(w.slice(0, n));
      w = w.slice(n);
    }
    line = w;
  };
  for (const w of text.split(/\s+/).filter(Boolean)) push(w);
  if (line) lines.push(line);
  if (lines.length > MAX_LINES) {
    lines.length = MAX_LINES;
    let last = lines[MAX_LINES - 1];
    while (last && textWidth(last + '…') > LABEL_W) last = last.slice(0, -1);
    lines[MAX_LINES - 1] = last.trimEnd() + '…';
  }
  wrapCache.set(text, lines);
  return lines;
}

function labelSvg(text: string, x: number, cy: number, anchor: 'middle' | 'start' = 'middle'): string {
  const lines = wrapLabel(text);
  const top = cy - ((lines.length - 1) * LINE_H) / 2;
  return `<text x="${x}" y="${top}" text-anchor="${anchor}">${lines.map((l, i) =>
    `<tspan x="${x}" ${i ? `dy="${LINE_H}"` : ''}>${escapeXml(l)}</tspan>`).join('')}</text>`;
}

function center(r: Room): Pt { return { x: r.x + ROOM_W / 2, y: r.y + ROOM_H / 2 }; }

// The point on a shape's outline in the direction given by a FRAC pair ([0..1, 0..1]).
function outlinePoint(sh: Shape, b: Box, f: [number, number]): Pt {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  if (sh === 'box' || sh === 'square') return { x: b.x + f[0] * b.w, y: b.y + f[1] * b.h };
  const dx = f[0] - 0.5, dy = f[1] - 0.5;
  const k = sh === 'dot' ? 1 / Math.hypot(dx, dy) : 1 / (Math.abs(dx) + Math.abs(dy));
  return { x: cx + dx * k * b.w / 2, y: cy + dy * k * b.h / 2 };
}

function escapeXml(s: string): string {
  return s.replace(/[<>&]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'));
}
