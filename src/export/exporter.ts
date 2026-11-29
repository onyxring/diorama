import type { World, Property, PropType } from '../model/world';

// An Exporter turns a World into source text for one target language. The model is
// target-neutral (property kinds like `text` and `words`); everything a target says about
// those kinds — how to write them, what to call them, whether to declare their types — lives
// here, so adding a language means implementing this and registering it in index.ts.
export interface Exporter {
  readonly id: string;         // stable key, e.g. "beguile"
  readonly label: string;      // display name, e.g. "Beguile"
  readonly extension: string;  // file extension incl. dot, e.g. ".bgl"
  export(world: World): string;
  /** The target's name for a property kind, shown in the panel's type dropdown. */
  kindLabel(kind: PropType): string;
  /** For targets that write type declarations: whether this property is declared unless the
   *  author says otherwise. Return null where declaring doesn't apply; targets without
   *  declarations leave this out, and the editor hides the "typed" switch. */
  typedDefault?(p: Property): boolean | null;
}

/** Whether `target` writes this property's type: the author's switch, else the target default. */
export function isTyped(target: Exporter, p: Property): boolean {
  const d = target.typedDefault?.(p);
  return d === null || d === undefined ? false : (p.typed ?? d);
}

/** Whether the "typed" switch means anything for this property under `target`. */
export function canType(target: Exporter, p: Property): boolean {
  const d = target.typedDefault?.(p);
  return d !== null && d !== undefined;
}
