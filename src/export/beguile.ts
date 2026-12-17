import type { Exporter } from './exporter';
import { isTyped } from './exporter';
import type { World, Room, Property, PropType } from '../model/world';
import { propType } from '../model/world';
import { prepare, quote, type Prepared } from './common';

// The Beguile target. Each object becomes `<type> <id> { … }`, its type being the class
// (object, room, …) from the Beguile library or your own code. Attributes go in one
// `attributes = { … };` line (typed like any other property, off by default); other properties are declared with their Beguile type
// (`string description = …;`) or assigned (`n_to = kitchen;`), per the "typed" switch.

const KIND_NAMES: Record<PropType, string> = {
  text: 'string', int: 'int', uint: 'uint', float: 'float', bool: 'bool', word: 'dictionaryWord',
  texts: 'array<string>', words: 'array<dictionaryWord>', ints: 'array<int>',
  attributes: 'array<attribute>', object: 'object', choice: 'choice',
};

// A dictionary word: `.word`, or, for one the dot form can't spell (starting with a digit,
// where `.101` would be a float), a string cast: `(dictionaryWord)"101"`.
function dictWord(w: string): string {
  const t = w.trim().replace(/[‘’]/g, "'");
  return /^[a-z]/i.test(t) ? `.${t}` : `(dictionaryWord)"${t}"`;
}

function emitProperty(p: Property, x: Prepared): string {
  const kind = propType(p);
  const v = p.value;
  const decl = (t: string) => (isTyped(beguileExporter, p) ? `${t} ` : '');
  switch (kind) {
    case 'object': {                           // the target's object name, or text as written
      const t = String(v ?? '').trim();
      if (!t) return '';
      return x.isObject(t) ? `    ${decl(x.typeOf(t))}${p.key} = ${x.idOf(t)};` : `    ${decl('object')}${p.key} = ${t};`;
    }
    case 'choice': { const t = String(v ?? '').trim(); return t ? `    ${decl(p.choiceType ?? '')}${p.key} = ${t};` : ''; }   // a name, as written
    case 'bool': return `    ${decl('bool')}${p.key} = ${v === true ? 'true' : 'false'};`;
    case 'int': case 'uint': case 'float': {
      const n = typeof v === 'number' ? v : (kind === 'float' ? parseFloat(String(v)) : parseInt(String(v), 10));
      return Number.isFinite(n) ? `    ${decl(kind)}${p.key} = ${n};` : '';
    }
    case 'word': {
      const w = String(Array.isArray(v) ? (v[0] ?? '') : v).trim();
      return w ? `    ${decl(KIND_NAMES.word)}${p.key} = ${dictWord(w)};` : '';
    }
    case 'attributes': {                       // a list other than `attributes`: identifiers
      const arr = Array.isArray(v) ? v.map(String).filter(Boolean) : [];
      return arr.length ? `    ${decl(KIND_NAMES.attributes)}${p.key} = {${arr.join(', ')}};` : '';
    }
    case 'texts': case 'words': case 'ints': {
      const arr = Array.isArray(v) ? v : String(v ?? '').split(/[,\n]/).map(s => s.trim()).filter(Boolean);
      if (!arr.length) return '';
      const elems = kind === 'words' ? arr.map((w) => dictWord(String(w)))
        : kind === 'ints' ? arr.map((n) => String(parseInt(String(n), 10) || 0))
        : arr.map((s) => quote(String(s)));
      return `    ${decl(KIND_NAMES[kind])}${p.key} = {${elems.join(', ')}};`;
    }
    default: return v ? `    ${decl('string')}${p.key} = ${quote(String(v))};` : '';
  }
}

function emitRoom(room: Room, x: Prepared): string {
  const lines: string[] = [`${x.typeOf(room.id)} ${x.idOf(room.id)} {`];
  // The parent is typed with the parent object's class (e.g. `room parent = bar;`).
  if (room.parent) lines.push(`    ${x.typeOf(room.parent)} parent = ${x.idOf(room.parent)};`);
  const attrs = x.attributesOf(room);
  const attrProp = room.properties.find((p) => p.key === 'attributes');
  const attrDecl = attrProp && isTyped(beguileExporter, attrProp) ? `${KIND_NAMES.attributes} ` : '';
  if (attrs.length) lines.push(`    ${attrDecl}attributes = {${attrs.join(', ')}};`);
  for (const p of x.propertiesOf(room)) {
    const line = emitProperty(p, x);
    if (line) lines.push(line);
  }
  for (const exit of room.exits) lines.push(`    // exit → ${x.idOf(exit.to)} (no direction assigned yet)`);
  lines.push('}');
  return lines.join('\n');
}

export const beguileExporter: Exporter = {
  id: 'beguile',
  label: 'Beguile',
  extension: '.bgl',

  kindLabel: (kind) => KIND_NAMES[kind],

  // Declared by default, except object references (exits like `n_to`) and `name`, which assign a
  // property the class already has; `name` is additive in Inform, and declaring it
  // `array<dictionaryWord>` is a compile error. Attribute lists are never declared.
  typedDefault(p) {
    const kind = propType(p);
    if (kind === 'choice') return p.choiceType ? true : null;   // typed only once it has a type name (the enum's definition is yours)
    // name and attributes are declared on the library's base class, so they need no type.
    return kind !== 'object' && p.key !== 'name' && p.key !== 'attributes';
  },

  export(world: World): string {
    const x = prepare(world);
    const header = `// ${world.name} — generated by diorama\n// Target: Beguile (github.com/onyxring/beguiler)\n`;
    return `${header}\n${world.rooms.map((r) => emitRoom(r, x)).join('\n\n')}\n`;
  },
};
