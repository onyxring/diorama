import type { Property, Room, World } from './world';
import { DIR_KEY, DIRECTIONS } from './stdlib';
import { migrateKinds, propType } from './world';
import { openDoc, LOCAL, type DocHandle } from './ydoc';

// The type library: one set of types shared by every map. Each type says how its objects are
// drawn (appearance only, never exported) and which properties new objects of that type start
// with. It syncs per user through the store server.

/** How an object is drawn on the canvas. */
export type Shape = 'box' | 'dot' | 'square' | 'diamond';
export const SHAPES: { id: Shape; label: string }[] = [
  { id: 'box', label: '▭  Box' },
  { id: 'dot', label: '●  Dot' },
  { id: 'square', label: '▪  Small square' },
  { id: 'diamond', label: '◆  Diamond' },
];

export interface TypeDef {
  name: string;                // as the author wrote it
  shape?: Shape;               // unset = box
  properties: Property[];      // copied onto objects of this type when they get it
}

// The library is a Yjs document of its own (see ydoc.ts), so it syncs across devices like a
// map. `lib` is the working copy the editor reads; saveTypes() writes what changed into the
// document, and changes from other devices are applied back into the same TypeDef objects.
const OLD_KEY = 'diorama.types';                 // the earlier localStorage-only library
const lib: Record<string, TypeDef> = {};         // keyed by lowercased name (Beguile is case-insensitive)
let handle: DocHandle | null = null;
const listeners = new Set<() => void>();

const ymap = () => handle!.doc.getMap<TypeDef>('types');

function pull(): void {
  const m = ymap();
  for (const k of Object.keys(lib)) if (!m.has(k)) delete lib[k];
  for (const [k, v] of m.entries()) {
    const copy = structuredClone(v);
    migrateKinds(copy.properties ?? []);
    if (lib[k]) { delete lib[k].shape; Object.assign(lib[k], copy); } else lib[k] = copy;
  }
}

/** Load the library (from the device cache, then the server). Call once at startup. */
export async function startTypes(): Promise<void> {
  handle = openDoc('types');
  await handle.local;
  pull();
  try {
    const old = JSON.parse(localStorage.getItem(OLD_KEY) || 'null') as Record<string, TypeDef> | null;
    if (old) { mergeTypes(old); localStorage.removeItem(OLD_KEY); }
  } catch { /* ignore an unreadable old library */ }
  // Rooms get compass exits by default, once per library (removing them later sticks).
  const meta = handle.doc.getMap('meta');
  if (!meta.get('seededRoomExits')) {
    addCompassExits(ensureTypeDef('room'));
    saveTypes();
    handle.doc.transact(() => meta.set('seededRoomExits', true), LOCAL);
  }
  handle.doc.on('update', (_u: Uint8Array, origin: unknown) => {
    if (origin === LOCAL) return;
    pull();
    for (const f of listeners) f();
  });
}

/** Give a type every direction property (`n_to` … `out_to`) it doesn't have yet. */
export function addCompassExits(def: TypeDef): void {
  for (const d of DIRECTIONS) {
    if (!def.properties.some((p) => p.key === DIR_KEY[d])) def.properties.push({ key: DIR_KEY[d], value: '', type: 'object' });
  }
}

/** Called when another device changes the library. */
export function onTypesChange(f: () => void): void { listeners.add(f); }

/** Write whatever changed in the library to its document. */
export function saveTypes(): void {
  if (!handle) return;
  const m = ymap();
  handle.doc.transact(() => {
    for (const k of [...m.keys()]) if (!lib[k]) m.delete(k);
    for (const [k, v] of Object.entries(lib)) {
      if (JSON.stringify(m.get(k)) !== JSON.stringify(v)) m.set(k, structuredClone(v));
    }
  }, LOCAL);
}

/** Add types from elsewhere (e.g. an older map that carried its own); existing ones win. */
export function mergeTypes(defs: Record<string, TypeDef>): void {
  for (const d of Object.values(defs)) {
    const k = d.name.toLowerCase();
    if (!lib[k]) lib[k] = d;
  }
  saveTypes();
}

export function typeDef(type: string): TypeDef | undefined {
  return lib[type.toLowerCase()];
}

/** Remove a type from the library. Objects of that type keep it as their type name. */
export function deleteTypeDef(type: string): void {
  delete lib[type.toLowerCase()];
  saveTypes();
}

/** A type's definition, created empty if it has none yet. */
export function ensureTypeDef(type: string): TypeDef {
  return (lib[type.toLowerCase()] ??= { name: type, properties: [] });
}

export function typeShape(type: string): Shape {
  return typeDef(type)?.shape ?? 'box';
}

/** The shape an object draws as: its own override, else its type's. */
export function shapeOf(room: Room): Shape {
  return room.shape ?? typeShape(room.type || 'object');
}

/** The names a `choice` property offers, and whose list they are. The type's definition of the
 *  property wins, so editing it there changes every object of that type. */
export function choiceOptions(room: Room, p: Property): { options: string[]; owner: Property } {
  if (!room.id) return { options: p.options ?? [], owner: p };   // editing a type's own defaults
  const def = typeDef(room.type || 'object')?.properties.find((q) => q.key === p.key && (q.options || q.choiceType));
  return def ? { options: def.options!, owner: def } : { options: p.options ?? [], owner: p };
}

/** A choice property with its type name filled in from wherever its options live (the type's). */
export function resolveChoice(room: Room, p: Property): Property {
  if (propType(p) !== 'choice') return p;
  const t = choiceOptions(room, p).owner.choiceType;
  return t === p.choiceType ? p : { ...p, choiceType: t };
}

/** The rows an object shows, in order: its type's properties and section headers in the type's
 *  order (`fromType`; reordered in the Types screen), then the object's own extra properties in
 *  its own order. A type property the object hasn't got yet appears as an unsaved copy of the
 *  type's default, which editing turns into the object's own. */
export function propertyLayout(room: Room): { p: Property; fromType: boolean }[] {
  const own = room.properties.filter((p) => p.key !== 'short_name');
  const def = room.id ? typeDef(room.type || 'object') : undefined;
  if (!def) return own.map((p) => ({ p, fromType: false }));
  const typeKeys = new Set(def.properties.map((d) => d.key));
  return [
    ...def.properties.map((d) => ({ p: d.section ? d : own.find((q) => q.key === d.key) ?? structuredClone(d), fromType: true })),
    ...own.filter((p) => !typeKeys.has(p.key)).map((p) => ({ p, fromType: false })),
  ];
}

/** Give an object any of its type's default properties it doesn't already have. */
export function applyTypeDefaults(room: Room): void {
  for (const p of typeDef(room.type || 'object')?.properties ?? []) {
    if (!room.properties.some((q) => q.key === p.key)) room.properties.push(structuredClone(p));
  }
}

/** Every type in the library or used in `world`, one per case-insensitive name, sorted. */
export function typeNames(world: World): string[] {
  const byKey = new Map<string, string>();
  for (const t of ['object', 'room', ...Object.values(lib).map((d) => d.name), ...world.rooms.map((r) => r.type)]) {
    if (t && !byKey.has(t.toLowerCase())) byKey.set(t.toLowerCase(), t);
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}
