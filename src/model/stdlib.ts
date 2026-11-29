import type { Direction, PropType } from './world';

// Facts about the Inform 6 standard library that every export target shares: its attributes,
// the properties that hold exits, and the usual kind of its common properties.

/** Standard Inform 6 attributes: offered when adding to an attribute list, and booleans with
 *  these names are exported as attributes. */
export const I6_ATTRIBUTES = [
  'absent', 'animate', 'clothing', 'concealed', 'container', 'door', 'edible', 'enterable',
  'female', 'light', 'lockable', 'locked', 'male', 'moved', 'neuter', 'on', 'open', 'openable',
  'pluralname', 'proper', 'scenery', 'static', 'supporter', 'switchable', 'talkable',
  'transparent', 'visited', 'workflag', 'worn',
];

/** The property holding each direction's exit (`n_to`, …). Its value is the target object. */
export const DIR_KEY: Record<Direction, string> = {
  n: 'n_to', s: 's_to', e: 'e_to', w: 'w_to', ne: 'ne_to', nw: 'nw_to', se: 'se_to', sw: 'sw_to',
  u: 'u_to', d: 'd_to', in: 'in_to', out: 'out_to',
};
export const DIRECTIONS = Object.keys(DIR_KEY) as Direction[];

/** The usual kind of the library's common properties, for new properties with these names. */
export const KNOWN_PROP_TYPES: Record<string, PropType> = {
  description: 'text', initial: 'text', when_on: 'text', when_off: 'text',
  when_open: 'text', when_closed: 'text', before: 'text', after: 'text',
  name: 'words', synonyms: 'words',
  adjective: 'words', plural: 'words',
  dark: 'bool', scenery: 'bool', static: 'bool', concealed: 'bool', edible: 'bool',
  open: 'bool', openable: 'bool', locked: 'bool', lockable: 'bool', container: 'bool',
  supporter: 'bool', enterable: 'bool', switchable: 'bool', on: 'bool', light: 'bool',
  capacity: 'int', weight: 'int',
  attributes: 'attributes',
  n_to: 'object', s_to: 'object', e_to: 'object', w_to: 'object', ne_to: 'object', nw_to: 'object',
  se_to: 'object', sw_to: 'object', u_to: 'object', d_to: 'object', in_to: 'object', out_to: 'object',
};
