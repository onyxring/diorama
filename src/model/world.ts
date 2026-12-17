import type { Shape } from './types';
import { DIR_KEY, KNOWN_PROP_TYPES } from './stdlib';

// ─────────────────────────────────────────────────────────────────────────────
// The world model — diorama's single source of truth.
//
// The editor and dictation MUTATE this; exporters READ it. Keeping it a plain,
// serializable data structure (no DOM, no framework) means it round-trips to JSON
// for save/load and stays decoupled from both the UI and the output languages.
// ─────────────────────────────────────────────────────────────────────────────

/** Logical/compass directions an exit can carry. Optional — an exit may be undirected. */
export type Direction =
  | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
  | 'u' | 'd' | 'in' | 'out';

export const OPPOSITE: Record<Direction, Direction> = {
  n: 's', s: 'n', e: 'w', w: 'e', ne: 'sw', sw: 'ne', nw: 'se', se: 'nw',
  u: 'd', d: 'u', in: 'out', out: 'in',
};

/** A named value on a room or thing. Exporters map these onto target-language fields. */
export type PropertyValue = string | number | boolean | string[];

/** What kind of value a property holds. Target-neutral: it decides the editor the panel shows,
 *  and each export target decides how to write it and what to call it (see export/exporter.ts). */
export type PropType =
  | 'text' | 'int' | 'uint' | 'float' | 'bool' | 'word'
  | 'texts' | 'words' | 'ints' | 'attributes' | 'object' | 'choice';

export const PROP_TYPES: PropType[] = [
  'text', 'int', 'uint', 'float', 'bool', 'word', 'texts', 'words', 'ints', 'attributes', 'object', 'choice',
];

/** Kinds that hold a list of values. */
const LIST_TYPES = new Set<PropType>(['texts', 'words', 'ints', 'attributes']);

/** Property kinds from before they were target-neutral (they were Beguile type names). */
const OLD_KINDS: Record<string, PropType> = {
  string: 'text', dictionaryWord: 'word', 'array<string>': 'texts',
  'array<dictionaryWord>': 'words', 'array<int>': 'ints', 'array<attribute>': 'attributes',
};

/** Bring a property list stored before the rename up to date, in place. */
export function migrateKinds(props: Property[]): void {
  for (const p of props) if (p.type && OLD_KINDS[p.type]) p.type = OLD_KINDS[p.type];
}



/** The object an `object`-typed property points at, if its value is one on the map. A value
 *  that isn't an object id is free text (an identifier defined outside the map). */
export function refTarget(world: World, p: Property): Room | undefined {
  return typeof p.value === 'string' && p.value ? world.rooms.find((r) => r.id === p.value) : undefined;
}

export function isArrayType(t: PropType): boolean { return LIST_TYPES.has(t); }

export interface Property {
  key: string;                 // e.g. "description", "dark", "name"
  value: PropertyValue;        // for `object`: the target object's id, or free text
  type?: PropType;             // omitted → inferred from the value / known-key defaults
  typed?: boolean;             // for targets that declare types: write it (`string x = …;`)? unset = target default
  section?: boolean;           // a section header in the panel's list (key = its title); never exported
  options?: string[];          // `choice`: the names offered (a type's own list wins; see choiceOptions)
  choiceType?: string;         // `choice`: the type its names belong to (an enum declared in your code)
}


/** A connection from one room to another. */
export interface Exit {
  to: string;                  // target Room id
  dir?: Direction;             // optional direction (drives compass exits on export)
  oneWay?: boolean;            // default false → a reciprocal exit is implied
}

/** An object placed in a room (or, later, inside another thing). */
export interface Thing {
  id: string;
  name: string;
  properties: Property[];
}

/** A world object — a room, an item, an NPC, … Position is editor layout only. (Named `Room`
 *  for historical reasons; `type` distinguishes what it actually is.) */
export interface Room {
  id: string;
  name: string;                // Beguile object identifier — unique; derived from short name once
  type: string;                // "object" (default), "room", "door", … — an authoring label
  x: number;                   // canvas position
  y: number;
  parent?: string;             // id of the containing object, if any
  shape?: Shape;               // display override; unset = the type's shape (never exported)
  properties: Property[];      // description, flags, …
  exits: Exit[];
  things: Thing[];
}

/** A whole world — the thing an Exporter turns into source code. */
export interface World {
  name: string;
  start?: string;              // id of the starting room
  rooms: Room[];
}

// ── construction helpers ─────────────────────────────────────────────────────

let counter = 0;
export function newId(prefix = 'r'): string {
  counter += 1;
  return `${prefix}${counter}_${Math.random().toString(36).slice(2, 7)}`;
}

export function emptyWorld(name = 'Untitled World'): World {
  return { name, rooms: [] };
}

export function createRoom(x: number, y: number, type = 'object'): Room {
  // No name yet → the first short name given will derive it (see setShortName).
  return { id: newId('r'), name: '', type: type || 'object', x, y, properties: [], exits: [], things: [] };
}

// A room's `name` is its Beguile OBJECT IDENTIFIER — code, not prose, and unique across the
// world. It's derived from the human short name the FIRST time one is given ("The Dining Room"
// → `diningRoom`); after that it's stable (renaming the short name won't change it), though the
// author may edit it directly. Beguile is case-insensitive, so casing is cosmetic.
export function beguileIdent(s: string): string {
  const stripped = s.trim().replace(/^(the|a|an)\s+/i, '');
  const words = stripped.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (words.length === 0) return '';
  const id = words[0].toLowerCase()
    + words.slice(1).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join('');
  return /^[0-9]/.test(id) ? '_' + id : id;
}

// Coerce arbitrary text into a valid identifier (for manual object-name edits).
function sanitizeIdent(s: string): string {
  const id = s.trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[0-9]/.test(id) ? '_' + id : id;
}

/** Make `base` unique among the world's object names (appends 2, 3, … on collision). */
export function uniqueName(world: World, base: string, exceptId?: string): string {
  const b = base || 'object';
  const taken = new Set(
    world.rooms.filter((r) => r.id !== exceptId).map((r) => r.name).filter(Boolean),
  );
  if (!taken.has(b)) return b;
  let n = 2;
  while (taken.has(`${b}${n}`)) n += 1;
  return `${b}${n}`;
}

/** The printed name shown to the player / on the canvas (the short name). */
export function printedName(room: Room): string {
  const sn = room.properties.find((p) => p.key === 'short_name')?.value;
  return (sn ? String(sn) : '') || room.name || 'New object';
}

/** Set the printed short name. Derives the object identifier from it ONLY if none is set yet. */
export function setShortName(world: World, room: Room, printed: string): void {
  const t = printed.trim();
  if (t) setProperty(room, 'short_name', t);
  else room.properties = room.properties.filter((p) => p.key !== 'short_name');
  if (!room.name) {
    const base = beguileIdent(t);
    if (base) room.name = uniqueName(world, base, room.id);
  }
}

/** Re-derive the object identifier from the current short name (e.g. after a mistranscription). */
export function regenerateObjectName(world: World, room: Room): void {
  const sn = room.properties.find((p) => p.key === 'short_name')?.value;
  const base = beguileIdent(sn ? String(sn) : '');
  if (base) room.name = uniqueName(world, base, room.id);
}

/** Set the object identifier directly (manual edit); coerced to a valid, unique identifier. */
export function setObjectName(world: World, room: Room, id: string): void {
  const base = sanitizeIdent(id);
  room.name = base ? uniqueName(world, base, room.id) : '';
}

/** Point `from`'s exit in `dir` at `to`. The target's opposite exit is filled in too when
 *  `reciprocal` says it has that property and it's empty. */
export function connect(world: World, fromId: string, toId: string, dir: Direction,
                        reciprocal: (room: Room, key: string) => boolean): void {
  const from = world.rooms.find((r) => r.id === fromId);
  const to = world.rooms.find((r) => r.id === toId);
  if (!from || !to || fromId === toId) return;
  const back = DIR_KEY[OPPOSITE[dir]];
  // Re-pointing an exit drops the old target's return exit, or its line would stay.
  const oldId = from.properties.find((p) => p.key === DIR_KEY[dir])?.value;
  const old = oldId && oldId !== toId ? world.rooms.find((r) => r.id === oldId) : undefined;
  const oldBack = old?.properties.find((p) => p.key === back);
  if (oldBack && oldBack.value === fromId) oldBack.value = '';
  upsertProperty(from, DIR_KEY[dir], toId, 'object');
  const cur = to.properties.find((p) => p.key === back);
  if (reciprocal(to, back) && (!cur || !cur.value)) upsertProperty(to, back, fromId, 'object');
}

/** Clear every exit between two objects, both ways (the properties stay, emptied). */
export function disconnect(world: World, aId: string, bId: string): void {
  for (const [x, y] of [[aId, bId], [bId, aId]]) {
    const r = world.rooms.find((q) => q.id === x);
    if (!r) continue;
    for (const p of r.properties) if (p.type === 'object' && p.value === y) p.value = '';
    r.exits = r.exits.filter((e) => e.to !== y);
  }
}

/** Delete an object and clear any exits, references or parent links pointing at it. */
export function deleteRoom(world: World, id: string): void {
  world.rooms = world.rooms.filter(r => r.id !== id);
  for (const r of world.rooms) {
    r.exits = r.exits.filter(e => e.to !== id);
    for (const p of r.properties) if (p.type === 'object' && p.value === id) p.value = '';
    if (r.parent === id) delete r.parent;
  }
}

/** Turn exits from the earlier exit list into direction properties. Returns true if any moved. */
export function migrateExits(world: World): boolean {
  let moved = false;
  for (const r of world.rooms) {
    const keep = [];
    for (const e of r.exits) {
      if (!e.dir) { keep.push(e); continue; }
      if (!r.properties.some((p) => p.key === DIR_KEY[e.dir!] && p.value)) upsertProperty(r, DIR_KEY[e.dir], e.to, 'object');
      moved = true;
    }
    r.exits = keep;
  }
  return moved;
}

/** Canvas grid cell size; rooms snap to it. */
export const GRID = 40;
export const snap = (v: number): number => Math.round(v / GRID) * GRID;

export function setProperty(target: Room | Thing, key: string, value: PropertyValue): void {
  const existing = target.properties.find(p => p.key === key);
  if (existing) existing.value = value;
  else target.properties.push({ key, value });
}

// Well-known IF property names → their most common Beguile type. Others default to string.

export function defaultPropType(key: string): PropType {
  return KNOWN_PROP_TYPES[key.trim().toLowerCase()] ?? 'text';
}

/** The effective type of a property — explicit, else the known-key default, else inferred. */
export function propType(p: Property): PropType {
  if (p.type) return p.type;
  const known = KNOWN_PROP_TYPES[p.key.trim().toLowerCase()];
  if (known) return known;
  if (typeof p.value === 'boolean') return 'bool';
  if (typeof p.value === 'number') return 'int';
  if (Array.isArray(p.value)) return 'texts';
  return 'text';
}

/** Convert a value to another property type (used when the user changes a property's type). */
export function coerceValue(v: PropertyValue, to: PropType): PropertyValue {
  const text = Array.isArray(v) ? v.join(', ') : String(v ?? '');
  const list = Array.isArray(v) ? v : text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  switch (to) {
    case 'bool': return typeof v === 'boolean' ? v : ['true', 'yes', '1', 'on'].includes(text.trim().toLowerCase());
    case 'int': case 'uint': { const n = parseInt(text, 10); const m = Number.isFinite(n) ? n : 0; return to === 'uint' ? Math.max(0, m) : m; }
    case 'float': { const n = parseFloat(text); return Number.isFinite(n) ? n : 0; }
    case 'word': return text.trim().split(/\s+/)[0] || '';
    case 'texts': case 'words': case 'ints': case 'attributes': return list;
    default: return text;   // 'text', 'object'
  }
}

/** The empty/initial value for a property type. */
export function emptyValue(type: PropType): PropertyValue {
  if (isArrayType(type)) return [];
  switch (type) { case 'bool': return false; case 'int': case 'uint': case 'float': return 0; default: return ''; }
}

export function upsertProperty(room: Room, key: string, value: PropertyValue, type?: PropType): void {
  const p = room.properties.find((x) => x.key === key);
  if (p) { p.value = value; if (type) p.type = type; }
  else room.properties.push({ key, value, type: type ?? defaultPropType(key) });
}

export function removeProperty(room: Room, key: string): void {
  room.properties = room.properties.filter((p) => p.key !== key);
}

export function roomName(world: World, id: string): string {
  return world.rooms.find(r => r.id === id)?.name ?? id;
}
