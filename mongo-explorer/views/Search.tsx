import React, { useMemo } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { FlatField } from '../fields';
import { getColorForType } from '../utils';

interface SearchViewProps {
  fields: FlatField[];
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (match: FlatField) => void;
}

const MAX_RESULTS = 500;

export const SearchView: React.FC<SearchViewProps> = ({ fields, query, onQueryChange, onSelect }) => {
  const term = query.trim().toLowerCase();

  const { groups, total, locations } = useMemo(() => {
    // A dotted query targets the full path, a plain one the field name.
    const matches = term
      ? fields.filter((f) => (term.includes('.') ? f.path : f.name).toLowerCase().includes(term))
      : [];
    const byName = new Map<string, FlatField[]>();
    matches.slice().sort((a, b) =>
      a.path.localeCompare(b.path) ||
      a.database.name.localeCompare(b.database.name) ||
      a.collection.name.localeCompare(b.collection.name),
    ).slice(0, MAX_RESULTS).forEach((m) => {
      byName.set(m.path, [...(byName.get(m.path) || []), m]);
    });
    return {
      groups: Array.from(byName.entries()),
      total: matches.length,
      locations: new Set(matches.map((m) => `${m.database.name}.${m.collection.name}`)).size,
    };
  }, [fields, term]);

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div>
        <h1 className="text-3xl font-bold text-slate-900">Global field search</h1>
        <p className="text-slate-500 mt-1">Find a field in every database and collection of the scan.</p>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
        <input
          autoFocus
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Field name, e.g. name, email, profile.phone..."
          className="w-full pl-10 pr-4 py-3 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
        />
      </div>

      {term && (
        <p className="text-sm text-slate-500">
          {total} occurrence{total === 1 ? '' : 's'} in {locations} collection{locations === 1 ? '' : 's'}
          {total > MAX_RESULTS && ` (first ${MAX_RESULTS} shown, refine the search)`}
        </p>
      )}

      {groups.map(([path, matches]) => (
        <div key={path} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="font-mono text-sm font-semibold text-slate-900 break-all">{path}</span>
            <span className="text-xs text-slate-400 whitespace-nowrap pl-4">{matches.length}×</span>
          </div>
          {matches.map((m) => (
            <button
              key={`${m.database.name}.${m.collection.name}`}
              onClick={() => onSelect(m)}
              className="group w-full px-5 py-2.5 flex items-center gap-4 text-left text-sm hover:bg-indigo-50 border-b border-slate-50 last:border-0"
            >
              <span className="flex-1 font-mono text-slate-700 truncate">
                {m.database.name}.<span className="font-semibold">{m.collection.name}</span>
              </span>
              <span className={`text-[10px] px-2 py-0.5 rounded-full border font-medium uppercase ${getColorForType(m.field.inferred_type)}`}>
                {m.field.inferred_type}
              </span>
              <span className="w-12 text-right font-mono text-xs text-slate-500">{Math.round(m.field.presence_percent)}%</span>
              <ArrowRight size={16} className="text-slate-300 group-hover:text-indigo-500" />
            </button>
          ))}
        </div>
      ))}

      {term && total === 0 && <div className="py-12 text-center text-slate-400 italic">No field matches "{query}".</div>}
    </div>
  );
};
