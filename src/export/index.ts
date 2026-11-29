import type { Exporter } from './exporter';
import { beguileExporter } from './beguile';
import { inform6Exporter } from './inform6';
import { getSettings, saveSettings } from '../settings';

// Registry of export targets. They appear in the Export sheet automatically.
export const exporters: Exporter[] = [
  beguileExporter,
  inform6Exporter,
];

export function getExporter(id: string): Exporter | undefined {
  return exporters.find(e => e.id === id);
}

/** The target the Export sheet and the property editor use (remembered per device). */
export function activeExporter(): Exporter {
  return getExporter(getSettings().exportTarget) ?? beguileExporter;
}

export function setActiveExporter(id: string): void {
  saveSettings({ exportTarget: id });
}

export type { Exporter };
export { isTyped, canType } from './exporter';
