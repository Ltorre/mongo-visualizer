import { ClusterScan, Database, Collection, Field } from './types';

export interface FlatField {
  database: Database;
  collection: Collection;
  field: Field;
  /** Full dotted path from the document root, e.g. "profile.firstName". */
  path: string;
  /** Last segment of the path. */
  name: string;
  /** True when a parent is an array, e.g. "emails.address". */
  inArray: boolean;
}

export const flattenFields = (data: ClusterScan): FlatField[] => {
  const result: FlatField[] = [];
  for (const database of data.databases) {
    for (const collection of database.collections) {
      const walk = (fields: Field[], parent: string, inArray: boolean) => {
        for (const field of fields) {
          // The scanner emits "foo[]" entries next to "foo" to describe array items.
          if (field.path.endsWith('[]')) continue;
          // Nested paths are relative in scanner output, but some files carry full paths.
          const path = !parent || field.path.startsWith(`${parent}.`) ? field.path : `${parent}.${field.path}`;
          result.push({ database, collection, field, path, name: path.split('.').pop() || path, inArray });
          if (field.nested_fields?.length) walk(field.nested_fields, path, inArray || field.types.some((t) => t.type === 'array'));
        }
      };
      walk(collection.fields || [], '', false);
    }
  }
  return result;
};
