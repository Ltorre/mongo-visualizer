import React, { useMemo, useState } from 'react';
import { AlertCircle, Download, Search, Upload } from 'lucide-react';
import { FlatField } from '../fields';
import { detectPii, PiiCategory, PiiMatch, STRATEGIES } from '../pii';
import { buildRulesYaml, fieldKey, parseRules, ruleParents, ruleStrategies, RulesFile } from '../piiRules';

/** User choices, kept by the parent so they survive navigation. */
export interface PiiState {
  selected: Record<string, boolean>;
  strategies: Record<string, string | null>;
  file: RulesFile | null;
}

export const emptyPiiState: PiiState = { selected: {}, strategies: {}, file: null };

interface PiiViewProps {
  fields: FlatField[];
  state: PiiState;
  onChange: (state: PiiState) => void;
  onSelect: (match: FlatField) => void;
}

interface Row {
  key: string;
  match: FlatField;
  pii: PiiMatch;
  inRules: boolean;
  checked: boolean;
  strategy: string | null;
}

export const PiiView: React.FC<PiiViewProps> = ({ fields, state, onChange, onSelect }) => {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<PiiCategory | ''>('');
  const [status, setStatus] = useState<'all' | 'selected' | 'missing'>('all');
  const [error, setError] = useState<string | null>(null);

  const covered = useMemo(() => ruleStrategies(state.file), [state.file]);

  const rows = useMemo(() => {
    const result: Row[] = [];
    const parents = ruleParents(covered);
    fields.forEach((match) => {
      const key = fieldKey(match.database.name, match.collection.name, match.path);
      const inRules = covered.has(key);
      const detected = detectPii(match);
      if (!inRules && (!detected || parents.has(key))) return;
      const pii: PiiMatch = detected || { category: 'From rules file', confidence: 'high', strategy: covered.get(key)! };
      result.push({
        key,
        match,
        pii,
        inRules,
        checked: !match.inArray && (state.selected[key] ?? (inRules || (!state.file && pii.confidence === 'high'))),
        strategy: key in state.strategies ? state.strategies[key] : inRules ? covered.get(key)! : pii.strategy,
      });
    });
    return result;
  }, [fields, covered, state]);

  // Rule entries with no counterpart in this scan (renamed, rare or inside an array).
  const unmatched = useMemo(() => {
    const found = new Set(rows.map((r) => r.key));
    return (Array.from(covered.keys()) as string[]).filter((k) => !found.has(k)).map((k) => (JSON.parse(k) as string[]).join('.'));
  }, [rows, covered]);

  const term = search.trim().toLowerCase();
  const visible = rows.filter((r) =>
    (!term || `${r.match.database.name}.${r.match.collection.name}.${r.match.path}`.toLowerCase().includes(term)) &&
    (!category || r.pii.category === category) &&
    (status === 'all' || (status === 'selected' ? r.checked : !r.inRules)),
  );

  const groups = new Map<string, Row[]>();
  visible.forEach((r) => {
    const group = `${r.match.database.name}.${r.match.collection.name}`;
    groups.set(group, [...(groups.get(group) || []), r]);
  });

  const categories = Array.from(new Set(rows.map((r) => r.pii.category))).sort();
  const selectedRows = rows.filter((r) => r.checked);

  const setChecked = (targets: Row[], checked: boolean) => {
    const selected = { ...state.selected };
    targets.filter((r) => !r.match.inArray).forEach((r) => { selected[r.key] = checked; });
    onChange({ ...state, selected });
  };

  const importFile = async (file: File) => {
    try {
      // A new file resets earlier choices so that it is shown as written.
      onChange({ ...emptyPiiState, file: parseRules(file.name, await file.text()) });
      setError(null);
    } catch (err) {
      setError(`Could not import ${file.name}: ${err instanceof Error ? err.message : err}`);
    }
  };

  const exportFile = () => {
    const yaml = buildRulesYaml(
      selectedRows.map((r) => ({
        db: r.match.database.name,
        collection: r.match.collection.name,
        path: r.match.path,
        strategy: r.strategy,
      })),
      new Set(rows.filter((r) => r.inRules && !r.checked && !r.match.inArray).map((r) => r.key)),
      state.file,
      fields,
    );
    const url = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pii-rules.yaml';
    link.click();
    URL.revokeObjectURL(url);
  };

  const selectClass = 'bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm';

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-900">Personal data (PII)</h1>
          <p className="text-slate-500 mt-1">
            {selectedRows.length} selected out of {rows.length} candidate fields. Detection uses field names only:
            review it. Fields inside arrays are listed but not exported: a plain update cannot rewrite them.
          </p>
        </div>
        <div className="flex gap-2">
          <label className="cursor-pointer flex items-center gap-2 px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap">
            <Upload size={16} /> Import rules
            <input
              type="file"
              accept=".yaml,.yml"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) importFile(file);
                e.target.value = '';
              }}
            />
          </label>
          <button
            onClick={exportFile}
            disabled={selectedRows.length === 0 && !state.file}
            className="flex items-center gap-2 px-3 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 disabled:opacity-40 whitespace-nowrap"
          >
            <Download size={16} /> Export pii-rules.yaml
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 text-red-700 rounded-lg flex items-center gap-3 text-sm">
          <AlertCircle size={18} className="shrink-0" /> {error}
        </div>
      )}

      {state.file && (
        <div className="p-4 bg-indigo-50 text-indigo-900 rounded-lg text-sm">
          <span className="font-semibold">{state.file.fileName}</span>: {state.file.rules.length} rules, {covered.size} field entries,
          {' '}{rows.filter((r) => !r.inRules).length} candidates not covered.
          {unmatched.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer">{unmatched.length} rule entries not found in this scan (kept on export)</summary>
              <ul className="mt-2 font-mono text-xs space-y-0.5">{unmatched.map((u) => <li key={u}>{u}</li>)}</ul>
            </details>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <div className="relative flex-1 min-w-64">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by database, collection or field..."
            className={`${selectClass} w-full pl-10`}
          />
        </div>
        <select className={selectClass} value={category} onChange={(e) => setCategory(e.target.value as PiiCategory | '')}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select className={selectClass} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="all">All candidates</option>
          <option value="selected">Selected only</option>
          {state.file && <option value="missing">Not in rules file</option>}
        </select>
      </div>

      {Array.from(groups.entries()).map(([group, groupRows]) => (
        <div key={group} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <label className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={groupRows.some((r) => r.checked) && groupRows.every((r) => r.checked || r.match.inArray)}
              onChange={(e) => setChecked(groupRows, e.target.checked)}
            />
            <span className="font-mono text-sm font-semibold text-slate-900">{group}</span>
          </label>
          {groupRows.map((r) => (
            <div key={r.key} className="px-5 py-2 flex flex-wrap items-center gap-3 border-b border-slate-50 last:border-0 text-sm">
              <input type="checkbox" aria-label={`${group}.${r.match.path}`} checked={r.checked} disabled={r.match.inArray} onChange={(e) => setChecked([r], e.target.checked)} />
              <button onClick={() => onSelect(r.match)} className="flex-1 min-w-40 text-left font-mono text-slate-700 hover:text-indigo-600 break-all">
                {r.match.path}
              </button>
              {r.match.inArray && (
                <span className="text-[10px] font-semibold uppercase text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full" title="Not exported: a plain update cannot rewrite a field inside an array">in array</span>
              )}
              {r.inRules && <span className="text-[10px] font-semibold uppercase text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">in rules</span>}
              {!r.inRules && r.pii.confidence === 'review' && (
                <span className="text-[10px] font-semibold uppercase text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full">to review</span>
              )}
              <span className="w-28 text-xs text-slate-500">{r.pii.category}</span>
              <select
                aria-label={`Strategy for ${group}.${r.match.path}`}
                disabled={r.match.inArray}
                className="w-52 bg-white border border-slate-200 rounded px-2 py-1 text-xs font-mono"
                value={r.strategy ?? ''}
                onChange={(e) => onChange({ ...state, strategies: { ...state.strategies, [r.key]: e.target.value || null } })}
              >
                <option value="">null</option>
                {r.strategy && !STRATEGIES.includes(r.strategy) && <option value={r.strategy}>{r.strategy}</option>}
                {STRATEGIES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          ))}
        </div>
      ))}

      {visible.length === 0 && <div className="py-12 text-center text-slate-400 italic">No candidate field matches.</div>}
    </div>
  );
};
