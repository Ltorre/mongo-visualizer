import { Document, parseDocument } from 'yaml';
import { FlatField } from './fields';

/** One selected field, ready to be written to a rules file. */
export interface PiiSelection {
  db: string;
  collection: string;
  path: string;
  strategy: string | null;
}

interface Rule {
  id?: string;
  db: string;
  collection: string;
  anonymize?: Record<string, string | null>;
  selector?: Record<string, unknown>;
}

export interface RulesFile {
  fileName: string;
  source: string;
  rules: Rule[];
}

export const UNKNOWN_SELECTOR = '__TODO_SELECTOR__';

export const parseRules = (fileName: string, source: string): RulesFile => {
  const doc = parseDocument(source);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  const rules = doc.toJS()?.rules;
  if (!Array.isArray(rules) || rules.some((r) => !r?.db || !r?.collection)) {
    throw new Error("Expected a 'rules' list where every rule has 'db' and 'collection'.");
  }
  return { fileName, source, rules };
};

export const fieldKey = (db: string, collection: string, path: string) => JSON.stringify([db, collection, path]);

/** Strategy declared by the rules file for each field. */
export const ruleStrategies = (file: RulesFile | null) => {
  const result = new Map<string, string | null>();
  file?.rules.forEach((rule) => {
    Object.entries(rule.anonymize || {}).forEach(([path, strategy]) => {
      result.set(fieldKey(rule.db, rule.collection, path), strategy);
    });
  });
  return result;
};

const ancestors = (path: string) => {
  const parts = path.split('.');
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('.'));
};

/** Paths that already have a rule entry below them, as db/collection/path keys. */
export const ruleParents = (covered: Map<string, string | null>) =>
  new Set(Array.from(covered.keys()).flatMap((key) => {
    const [db, collection, path] = JSON.parse(key) as string[];
    return ancestors(path).map((parent) => fieldKey(db, collection, parent));
  }));

/** Subject keys and placeholder used by the imported rules, so new rules follow them. */
const subjectConvention = (rules: Rule[]) => {
  const keys = new Set<string>();
  let placeholder = '';
  rules.forEach((rule) => {
    Object.entries(rule.selector || {}).forEach(([key, value]) => {
      if (typeof value === 'string' && /^\{\{.+\}\}$/.test(value)) {
        placeholder = placeholder || value;
        if (key !== '_id') keys.add(key);
      }
    });
  });
  keys.add('userId');
  return { keys: Array.from(keys), placeholder: placeholder || '{{userId}}' };
};

const guessSelector = (fields: FlatField[], rules: Rule[], db: string, collection: string) => {
  const names = new Set(
    fields.filter((f) => f.database.name === db && f.collection.name === collection).map((f) => f.path),
  );
  const { keys, placeholder } = subjectConvention(rules);
  const key = keys.find((k) => names.has(k));
  return { [key || UNKNOWN_SELECTOR]: placeholder };
};

/**
 * Writes the selection in the pii-rules.yaml format. With an imported file, its
 * rules, comments and extra keys are kept; only 'anonymize' entries change.
 * `removed` lists the fields the user explicitly unticked.
 */
export const buildRulesYaml = (
  selection: PiiSelection[],
  removed: Set<string>,
  file: RulesFile | null,
  fields: FlatField[],
): string => {
  const doc = file
    ? parseDocument(file.source)
    : new Document({ version: '', rules: [] });
  const rules: Rule[] = file ? file.rules.map((r) => ({ ...r })) : [];
  const covered = ruleStrategies(file);

  // Edit existing entries in place.
  rules.forEach((rule, index) => {
    Object.keys(rule.anonymize || {}).forEach((path) => {
      const key = fieldKey(rule.db, rule.collection, path);
      if (removed.has(key)) {
        doc.deleteIn(['rules', index, 'anonymize', path]);
        return;
      }
      const chosen = selection.find((s) => fieldKey(s.db, s.collection, s.path) === key);
      if (chosen && chosen.strategy !== rule.anonymize![path]) {
        doc.setIn(['rules', index, 'anonymize', path], chosen.strategy);
      }
    });
  });

  const selected = new Set(selection.map((s) => fieldKey(s.db, s.collection, s.path)));
  const parents = ruleParents(new Map(Array.from(covered).filter(([key]) => !removed.has(key))));
  const additions = new Map<string, PiiSelection[]>();
  selection.forEach((s) => {
    const own = fieldKey(s.db, s.collection, s.path);
    // Skip fields already listed, and parents of fields already listed.
    if (covered.has(own) || parents.has(own)) return;
    // MongoDB rejects an update touching both a path and one of its parents.
    const parentHandled = ancestors(s.path).some((parent) => {
      const key = fieldKey(s.db, s.collection, parent);
      return selected.has(key) || (covered.has(key) && !removed.has(key));
    });
    if (parentHandled) return;
    const group = JSON.stringify([s.db, s.collection]);
    additions.set(group, [...(additions.get(group) || []), s]);
  });

  additions.forEach((items) => {
    const { db, collection } = items[0];
    const index = rules.findIndex((r) => r.db === db && r.collection === collection);
    if (index >= 0) {
      items.forEach((s) => {
        if (!doc.hasIn(['rules', index, 'anonymize'])) doc.setIn(['rules', index, 'anonymize'], doc.createNode({}));
        doc.setIn(['rules', index, 'anonymize', s.path], s.strategy);
      });
    } else {
      doc.addIn(['rules'], doc.createNode({
        id: `${db}.${collection}.pii`,
        description: 'TODO: describe why these fields are personal data.',
        db,
        collection,
        selector: guessSelector(fields, rules, db, collection),
        anonymize: Object.fromEntries(items.map((s) => [s.path, s.strategy])),
      }));
    }
  });

  doc.set('version', new Date().toISOString().slice(0, 10));
  return doc.toString({ lineWidth: 0 });
};
