/**
 * Shared with the page. Kept out of actions.ts because a 'use server' module may only
 * export async functions — exporting a constant from one fails the build at page-data
 * collection, not at type-check, so it is worth keeping the boundary obvious.
 */
export const FIELD_TYPES = ['textbox', 'textarea', 'number', 'email', 'phone', 'date',
  'boolean', 'select', 'multiselect', 'taxonomy', 'location', 'file'] as const;
export const CONTEXTS = ['crm', 'quick_add', 'application', 'public_form', 'export'] as const;
export const PII_CLASSES = ['none', 'personal', 'sensitive', 'financial'] as const;
