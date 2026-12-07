import { BookOpen, ExternalLink, FileSearch, Globe, Loader2, Save, Search, Trash2 } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MarkdownRenderer } from '../components/common/MarkdownRenderer';
import { api, getAuthHeaders, notifyUnauthorized } from '../services/api';
import { ResearchSession } from '../types/rahbar';

export function ResearchView() {
  const [sessions, setSessions] = useState<ResearchSession[]>([]);
  const [selected, setSelected] = useState<ResearchSession | null>(null);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<ResearchSession['mode']>('web');
  const [running, setRunning] = useState(false);
  const [researchStage, setResearchStage] = useState('Searching live Google sources...');
  const [streamMarkdown, setStreamMarkdown] = useState('');
  const [notes, setNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const res = await api.getResearchSessions();
      setSessions(res.sessions);
      if (!selected && res.sessions.length > 0) {
        setSelected(res.sessions[0]);
        setNotes(res.sessions[0].notes || '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load research sessions.');
    }
  }, [selected]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const handleRunResearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || running) return;
    const submittedQuery = query.trim();
    setRunning(true);
    setResearchStage('Searching live Google sources...');
    setStreamMarkdown('');
    setError(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/workspace/research/stream', {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        signal: controller.signal,
        body: JSON.stringify({ query: submittedQuery, mode }),
      });

      if (!res.ok || !res.body) {
        if (res.status === 401) notifyUnauthorized();
        const errPayload = await res.json().catch(() => ({ error: 'Research stream failed.' }));
        throw new Error(errPayload.error || 'Research query failed.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulated = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';

        for (const block of blocks) {
          const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
          if (!dataLine) continue;
          const raw = dataLine.slice(6).trim();
          if (!raw) continue;
          const event = JSON.parse(raw);
          if (event.type === 'status' && event.text) {
            setResearchStage(event.text);
          } else if (event.type === 'chunk' && event.text) {
            accumulated += event.text;
            setStreamMarkdown(accumulated);
          } else if (event.type === 'error') {
            throw new Error(event.error || 'Research query failed.');
          } else if (event.type === 'done' && event.session) {
            setQuery('');
            setSelected(event.session);
            setNotes(event.session.notes || '');
            await loadSessions();
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Research query failed.');
      }
    } finally {
      setRunning(false);
      setStreamMarkdown('');
      abortRef.current = null;
    }
  };

  const handleSaveNotes = async () => {
    if (!selected) return;
    setSavingNotes(true);
    setError(null);
    try {
      const res = await api.updateResearchNotes(selected.id, notes);
      setSelected(res.session);
      await loadSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save research notes.');
    } finally {
      setSavingNotes(false);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      setError(null);
      await api.deleteResearchSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      if (selected?.id === sessionId) {
        const remaining = sessions.filter((s) => s.id !== sessionId);
        setSelected(remaining[0] || null);
        setNotes(remaining[0]?.notes || '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete research session.');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Research Query Console */}
      <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-5">
        <div className="mb-3">
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Grounded Research Workspace
          </h2>
          <p className="text-xs text-slate-400">
            Powered by server-side Search Grounding. Verified sources and citations are displayed separately from AI analysis.
          </p>
        </div>

        <form onSubmit={handleRunResearch} className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Enter research topic, literature query, or fact-checking question..."
              className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#070B14] border border-slate-800">
            {(['web', 'deep', 'academic', 'document'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                  mode === m
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={running || !query.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
          >
            {running ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Globe className="w-3.5 h-3.5" />
            )}
            <span>{running ? researchStage : 'Run Grounded Research'}</span>
          </button>
        </form>

        {running && (
          <div className="mt-3 p-3 rounded-lg border border-blue-500/30 bg-blue-950/25 flex items-center gap-2.5 text-xs text-blue-200">
            <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
            <span className="font-medium">{researchStage}</span>
          </div>
        )}

        {error && (
          <div className="mt-3 p-3 rounded-lg border border-rose-500/30 bg-rose-950/30 text-xs text-rose-300">
            {error}
          </div>
        )}
      </section>

      {/* Split Workspace: History + Analysis + Sources */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Research History */}
        <aside className="lg:col-span-3 rounded-xl border border-slate-800/90 bg-[#0B1222] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800/80 text-xs font-semibold text-slate-200">
            Research History ({sessions.length})
          </div>
          <div className="divide-y divide-slate-800/60 max-h-[600px] overflow-y-auto">
            {sessions.length === 0 ? (
              <div className="p-5 text-xs text-slate-400 text-center">
                No research sessions yet.
              </div>
            ) : (
              sessions.map((s) => (
                <div
                  key={s.id}
                  className={`flex items-start justify-between gap-2 p-3.5 transition-colors ${
                    selected?.id === s.id ? 'bg-blue-600/10' : 'hover:bg-slate-800/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(s);
                      setNotes(s.notes || '');
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="text-xs font-medium text-slate-100 line-clamp-2">
                      {s.query}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1.5 font-mono">
                      <span className="capitalize">{s.mode}</span>
                      <span aria-hidden="true">·</span>
                      <span>{s.sources.length} sources</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSession(s.id)}
                    aria-label="Delete research session"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>

        {/* Main AI Analysis */}
        <div className="lg:col-span-6 space-y-6">
          <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-5 min-h-[360px]">
            {running ? (
              <div className="space-y-4">
                <div className="pb-3 border-b border-slate-800/80 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-blue-300">
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span className="font-medium">
                      {streamMarkdown ? 'Generating grounded report...' : researchStage}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="px-2.5 py-1 rounded bg-rose-600/80 hover:bg-rose-500 text-[11px] text-white font-medium"
                  >
                    Stop
                  </button>
                </div>
                {streamMarkdown ? (
                  <MarkdownRenderer content={streamMarkdown} />
                ) : (
                  <div className="h-48 flex items-center justify-center text-xs text-slate-400">
                    {researchStage}
                  </div>
                )}
              </div>
            ) : !selected ? (
              <div className="h-64 flex flex-col items-center justify-center text-center text-xs text-slate-400">
                <FileSearch className="w-8 h-8 text-slate-600 mb-2" />
                <p>Run a research query to view synthesized analysis and verified sources.</p>
              </div>
            ) : (
              <div>
                <div className="pb-3 mb-4 border-b border-slate-800/80">
                  <div className="text-xs text-blue-400 capitalize mb-1">
                    {selected.mode} Research · {selected.modelUsed}
                  </div>
                  <h3 className="font-display text-base font-semibold text-slate-100">
                    {selected.query}
                  </h3>
                </div>
                <MarkdownRenderer content={selected.analysisMarkdown} />
              </div>
            )}
          </section>

          {selected && (
            <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-5">
              <div className="flex items-center justify-between mb-2">
                <h4 className="font-display text-xs font-semibold text-slate-200">
                  Research Notes
                </h4>
                <button
                  type="button"
                  onClick={handleSaveNotes}
                  disabled={savingNotes}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                >
                  <Save className="w-3 h-3" />
                  <span>{savingNotes ? 'Saving...' : 'Save Notes'}</span>
                </button>
              </div>
              <textarea
                rows={4}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Record personal findings, literature annotations, or report outlines..."
                className="w-full p-3 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />
            </section>
          )}
        </div>

        {/* Verified Sources & Citations (Strictly Separate from AI Analysis) */}
        <aside className="lg:col-span-3 rounded-xl border border-slate-800/90 bg-[#0B1222] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800/80 flex items-center gap-2 text-xs font-semibold text-slate-200">
            <BookOpen className="w-3.5 h-3.5 text-blue-400" />
            <span>Verified Sources</span>
          </div>
          <div className="p-4 space-y-3 max-h-[600px] overflow-y-auto">
            {!selected ? (
              <p className="text-xs text-slate-500">Sources appear here when available.</p>
            ) : selected.sources.length === 0 ? (
              <p className="text-xs text-slate-400">
                No external web grounding sources were returned for this query.
              </p>
            ) : (
              selected.sources.map((src, idx) => (
                <a
                  key={src.uri}
                  href={src.uri}
                  target="_blank"
                  rel="noreferrer"
                  className="block p-3 rounded-lg border border-slate-800 bg-[#070B14] hover:border-blue-500/40 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-medium text-slate-200 line-clamp-2">
                      [{idx + 1}] {src.title}
                    </span>
                    <ExternalLink className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                  </div>
                  <div className="text-[11px] text-blue-400 truncate mt-1 font-mono">
                    {src.uri}
                  </div>
                </a>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
