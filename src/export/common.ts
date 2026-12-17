import type { World, Room, Property } from '../model/world';
import { roomName, propType } from '../model/world';
import { I6_ATTRIBUTES } from '../model/stdlib';
import { propertyLayout, resolveChoice } from '../model/types';

// What every target needs from a world before writing it: a unique identifier per object,
// object references resolved, and each object's attributes separated from its properties.

const ATTRS = new Set(I6_ATTRIBUTES);

export function ident(name: string, fallback: string): string {
  const id = name.trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^(\d)/, '_$1');
  return id.length ? id : fallback;
}

/** Inform-style string body: ~ for a double quote, ^ for a new line (Beguile and I6 alike). */
export function quote(s: string): string {
  return '"' + s.replace(/"/g, '~').replace(/\n/g, '^') + '"';
}

export interface Prepared {
  /** Identifier for an object id (unique across the world). */
  idOf(id: string): string;
  /** An object's type (its class), `object` if unset. */
  typeOf(id: string): string;
  /** True if `v` is the id of an object on the map (so a reference, not free text). */
  isObject(v: string): boolean;
  /** Attributes the object has: true booleans named after library attributes, plus its
   *  `attributes` list. */
  attributesOf(room: Room): string[];
  /** Everything else to write: not section headers, not what went into attributesOf. */
  propertiesOf(room: Room): Property[];
}

export function prepare(world: World): Prepared {
  const used = new Set<string>();
  const ids = new Map<string, string>();
  for (const room of world.rooms) {
    const base = ident(room.name, `room_${ids.size + 1}`);
    let name = base, n = 1;
    while (used.has(name)) name = `${base}_${++n}`;
    used.add(name);
    ids.set(room.id, name);
  }
  const isAttrBool = (p: Property) => propType(p) === 'bool' && ATTRS.has(p.key.trim().toLowerCase());
  const isAttrList = (p: Property) => p.key === 'attributes' && propType(p) === 'attributes';
  return {
    idOf: (id) => ids.get(id) ?? ident(roomName(world, id), id),
    typeOf: (id) => (world.rooms.find((r) => r.id === id)?.type || 'object').trim() || 'object',
    isObject: (v) => ids.has(v),
    attributesOf(room) {
      const out: string[] = [];
      for (const p of room.properties) {
        if (p.section) continue;
        if (isAttrBool(p) && p.value === true) out.push(p.key);
        else if (isAttrList(p) && Array.isArray(p.value)) for (const x of p.value) if (x) out.push(String(x));
      }
      return [...new Set(out)];
    },
    propertiesOf(room) {
      // The panel's order: the short name, then the type's properties in the type's order,
      // then the object's own extras.
      const laid = propertyLayout(room).map((r) => r.p).filter((p) => room.properties.includes(p));
      const ordered = [
        ...room.properties.filter((p) => p.key === 'short_name'),
        ...laid,
        ...room.properties.filter((p) => p.key !== 'short_name' && !laid.includes(p)),
      ];
      return ordered.filter((p) => !p.section && !isAttrBool(p) && !isAttrList(p)).map((p) => resolveChoice(room, p));
    },
  };
}
