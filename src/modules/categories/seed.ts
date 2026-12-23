/**
 * Initial category catalogue (PRD §6.1).
 *
 * The database migration seeds the same rows; the in-memory and file-backed
 * adapters seed from this list so every adapter serves the same categories.
 * Categories are maintained server-side — adding one needs no client release.
 */
import type { CategoryRecord } from '@/modules/types'

export const CATEGORY_SEED: readonly CategoryRecord[] = [
  { id: 'pcb-design', name: 'PCB Design', description: 'PCB design workflows and automation', sortOrder: 1, enabled: true },
  { id: 'schematic', name: 'Schematic', description: 'Schematic capture and connectivity', sortOrder: 2, enabled: true },
  { id: 'pcb-layout', name: 'PCB Layout', description: 'Placement, routing and layout utilities', sortOrder: 3, enabled: true },
  { id: 'component-mgmt', name: 'Component Mgmt', description: 'Component libraries and management', sortOrder: 4, enabled: true },
  { id: 'bom', name: 'BOM', description: 'Bill of materials tooling', sortOrder: 5, enabled: true },
  { id: 'design-review', name: 'Design Review', description: 'Design review checklists and review automation', sortOrder: 6, enabled: true },
  { id: 'dfm', name: 'DFM', description: 'Design for manufacturing checks', sortOrder: 7, enabled: true },
  { id: 'manufacturing', name: 'Manufacturing', description: 'Manufacturing and fabrication output', sortOrder: 8, enabled: true },
  { id: 'tools', name: 'Tools', description: 'General engineering tools', sortOrder: 9, enabled: true },
  { id: 'ai-agents', name: 'AI & Agents', description: 'AI and agent workflows', sortOrder: 10, enabled: true },
  { id: 'automation', name: 'Automation', description: 'Workflow automation', sortOrder: 11, enabled: true },
  { id: 'integration', name: 'Integration', description: 'Integrations with other systems', sortOrder: 12, enabled: true },
  { id: 'development', name: 'Development', description: 'Developer tooling', sortOrder: 13, enabled: true },
  { id: 'browser-search', name: 'Browser & Search', description: 'Browser and search utilities', sortOrder: 14, enabled: true },
  { id: 'memory-context', name: 'Memory & Context', description: 'Memory and context management', sortOrder: 15, enabled: true },
  { id: 'ui-themes', name: 'UI & Themes', description: 'User interface and themes', sortOrder: 16, enabled: true },
  { id: 'other', name: 'Other', description: 'Other artifacts', sortOrder: 17, enabled: true },
]
