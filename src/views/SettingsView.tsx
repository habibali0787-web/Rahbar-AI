import { Check, Copy, Database, Download, LogOut, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { StatusLabel } from '../components/common/StatusLabel';
import { PWAInstallButton } from '../components/pwa/PWAInstallUI';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { MemoryItem } from '../types/rahbar';

export function SettingsView() {
  const {
    profile,
    preferences,
    capabilities,
    signOut,
    setProfileState,
    setPreferencesState,
  } = useAuth();

  const [tab, setTab] = useState<
    'profile' | 'ai' | 'memory' | 'permissions' | 'data'
  >('profile');

  const [fullName, setFullName] = useState(profile?.fullName || '');
  const [timezone, setTimezone] = useState(profile?.timezone || 'UTC');
  const [language, setLanguage] = useState(profile?.language || 'en');
  const [theme, setTheme] = useState<'dark' | 'midnight' | 'light'>(
    preferences?.theme || 'dark'
  );
  const [defaultModel, setDefaultModel] = useState(
    preferences?.defaultModel || 'gemini-3.5-flash-lite'
  );
  const [requireApproval, setRequireApproval] = useState(
    preferences?.requireApprovalForExternal ?? true
  );
  const [memoryEnabled, setMemoryEnabled] = useState(
    preferences?.memoryEnabled ?? true
  );
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    preferences?.notificationsEnabled ?? true
  );

  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [newMemory, setNewMemory] = useState('');
  const [newMemoryCat, setNewMemoryCat] =
    useState<MemoryItem['category']>('preference');
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [supabaseStatus, setSupabaseStatus] = useState<{
    configured: boolean;
    tablesReady: boolean;
    bucketReady: boolean;
    lastError: string | null;
    lastSyncAt: string | null;
    host: string | null;
  } | null>(null);
  const [supabaseSql, setSupabaseSql] = useState('');
  const [sqlExpanded, setSqlExpanded] = useState(false);
  const [sqlCopied, setSqlCopied] = useState(false);
  const [syncingSupabase, setSyncingSupabase] = useState(false);

  useEffect(() => {
    api.getMemories()
      .then((res) => setMemories(res.memories))
      .catch(() => {
        // Handled globally if unauthorized
      });
  }, []);

  useEffect(() => {
    if (tab !== 'data') return;
    api.getSupabaseStatus()
      .then((res) => setSupabaseStatus(res.status))
      .catch(() => {});
  }, [tab]);

  const handleSaveProfileAndPrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const [profRes, prefRes] = await Promise.all([
        api.updateProfile({ fullName, timezone, language }),
        api.updatePreferences({
          theme,
          defaultModel,
          requireApprovalForExternal: requireApproval,
          memoryEnabled,
          notificationsEnabled,
        }),
      ]);
      setProfileState(profRes.profile);
      setPreferencesState(prefRes.preferences);
      setSavedNotice('Settings saved.');
      setTimeout(() => setSavedNotice(null), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemory.trim()) return;
    setError(null);
    try {
      const res = await api.addMemory({
        category: newMemoryCat,
        content: newMemory.trim(),
      });
      setMemories((prev) => [res.memory, ...prev]);
      setNewMemory('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add memory.');
    }
  };

  const handleExport = async () => {
    setError(null);
    try {
      const bundle = await api.exportWorkspaceData();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rahbar-ai-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleCopySql = async () => {
    setError(null);
    try {
      let sql = supabaseSql;
      if (!sql) {
        const res = await api.getSupabaseSql();
        sql = res.sql;
        setSupabaseSql(sql);
      }
      await navigator.clipboard.writeText(sql);
      setSqlCopied(true);
      setTimeout(() => setSqlCopied(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to copy Supabase SQL.');
    }
  };

  const handleSyncAllToSupabase = async () => {
    setSyncingSupabase(true);
    setError(null);
    try {
      const res = await api.syncSupabaseWorkspace();
      setSupabaseStatus(res.status);
      setSavedNotice('All workspace data synced to Supabase.');
      setTimeout(() => setSavedNotice(null), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Supabase sync failed.');
    } finally {
      setSyncingSupabase(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {error && (
        <div className="p-3.5 rounded-xl border border-rose-500/30 bg-rose-950/30 text-xs text-rose-300">
          {error}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#0B1222] border border-slate-800/90 w-fit">
        {[
          { id: 'profile' as const, label: 'Profile & Appearance' },
          { id: 'ai' as const, label: 'AI Models & Providers' },
          { id: 'memory' as const, label: 'Memory' },
          { id: 'permissions' as const, label: 'Permissions & Notifications' },
          { id: 'data' as const, label: 'Security & Data' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              tab === t.id
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {(tab === 'profile' || tab === 'permissions') && (
        <form
          onSubmit={handleSaveProfileAndPrefs}
          className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-6 space-y-5"
        >
          {tab === 'profile' ? (
            <>
              <div className="flex items-center gap-4">
                <img
                  src={profile?.avatarUrl || '/src/assets/images/avatar_rahbar_user_1794837240179.jpg'}
                  alt={profile?.fullName || 'User'}
                  referrerPolicy="no-referrer"
                  className="w-14 h-14 rounded-xl object-cover border border-slate-700"
                />
                <div>
                  <div className="text-sm font-semibold text-slate-100">
                    {profile?.fullName}
                  </div>
                  <div className="text-xs text-slate-400">{profile?.email}</div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Display Name
                  </label>
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Language
                  </label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
                  >
                    <option value="en">English</option>
                    <option value="ur">Urdu</option>
                    <option value="ar">Arabic</option>
                    <option value="hi">Hindi</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Timezone
                  </label>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
                  >
                    <option value="UTC">UTC</option>
                    <option value="America/Los_Angeles">America/Los_Angeles</option>
                    <option value="America/New_York">America/New_York</option>
                    <option value="Europe/London">Europe/London</option>
                    <option value="Asia/Kolkata">Asia/Kolkata</option>
                    <option value="Asia/Dubai">Asia/Dubai</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Appearance Theme
                  </label>
                  <select
                    value={theme}
                    onChange={(e) =>
                      setTheme(e.target.value as 'dark' | 'midnight' | 'light')
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
                  >
                    <option value="dark">Deep Navy (Default)</option>
                    <option value="midnight">Charcoal Midnight</option>
                  </select>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireApproval}
                  onChange={(e) => setRequireApproval(e.target.checked)}
                  className="mt-0.5 rounded border-slate-700 bg-[#070B14] text-blue-600"
                />
                <div>
                  <div className="text-sm font-medium text-slate-100">
                    Require Approval Before Sensitive Actions
                  </div>
                  <div className="text-xs text-slate-400">
                    Master Agent pauses at awaiting_approval before creating schedules, social drafts, or outbound messages.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={memoryEnabled}
                  onChange={(e) => setMemoryEnabled(e.target.checked)}
                  className="mt-0.5 rounded border-slate-700 bg-[#070B14] text-blue-600"
                />
                <div>
                  <div className="text-sm font-medium text-slate-100">
                    Enable Persistent Workspace Memory
                  </div>
                  <div className="text-xs text-slate-400">
                    Inject saved preferences and context facts into chat and agent planning prompts.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notificationsEnabled}
                  onChange={(e) => setNotificationsEnabled(e.target.checked)}
                  className="mt-0.5 rounded border-slate-700 bg-[#070B14] text-blue-600"
                />
                <div>
                  <div className="text-sm font-medium text-slate-100">
                    Workspace Notifications
                  </div>
                  <div className="text-xs text-slate-400">
                    Alert when background tasks complete, fail, or await approval.
                  </div>
                </div>
              </label>
            </div>
          )}

          <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between">
            <span className="text-xs text-emerald-400">{savedNotice || ''}</span>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save Changes</span>
            </button>
          </div>
        </form>
      )}

      {tab === 'ai' && (
        <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              AI Models & Server Provider Status
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              API secrets are managed strictly on the server via environment secrets—never stored in browser state or client source code.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Default Workspace Model
            </label>
            <div className="flex gap-3">
              <select
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                className="flex-1 max-w-sm px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
              >
                {(capabilities?.configuredModels || []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.providerName} · {m.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={async () => {
                  try {
                    setError(null);
                    const res = await api.updatePreferences({ defaultModel });
                    setPreferencesState(res.preferences);
                    setSavedNotice('Default model updated.');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Failed to update default model.');
                  }
                }}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
              >
                Update Default
              </button>
            </div>
            {savedNotice && <div className="text-xs text-emerald-400 mt-2">{savedNotice}</div>}
          </div>

          <div className="divide-y divide-slate-800/70 border border-slate-800/80 rounded-lg">
            {(capabilities?.providers || []).map((p) => (
              <div key={p.key} className="px-4 py-3 flex items-center justify-between">
                <span className="text-sm text-slate-200">{p.name}</span>
                <StatusLabel
                  status={p.configured ? 'connected' : 'configuration_required'}
                />
              </div>
            ))}
          </div>
        </section>
      )}

      {tab === 'memory' && (
        <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-6 space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Persistent AI Memory
          </h2>
          <form onSubmit={handleAddMemory} className="flex flex-col sm:flex-row gap-2.5">
            <select
              value={newMemoryCat}
              onChange={(e) => setNewMemoryCat(e.target.value as MemoryItem['category'])}
              className="px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200"
            >
              <option value="preference">Preference</option>
              <option value="fact">Fact</option>
              <option value="workflow">Workflow</option>
              <option value="context">Context</option>
            </select>
            <input
              type="text"
              value={newMemory}
              onChange={(e) => setNewMemory(e.target.value)}
              placeholder="Add persistent instruction or fact for RAHBAR AI..."
              className="flex-1 px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Memory</span>
            </button>
          </form>

          <div className="divide-y divide-slate-800/70">
            {memories.length === 0 ? (
              <div className="py-6 text-xs text-slate-400 text-center">
                No memory items stored yet.
              </div>
            ) : (
              memories.map((m) => (
                <div key={m.id} className="py-3 flex items-center justify-between gap-3">
                  <div>
                    <span className="text-[11px] font-mono text-blue-400 mr-2">
                      [{m.category}]
                    </span>
                    <span className="text-xs text-slate-200">{m.content}</span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        setError(null);
                        await api.deleteMemory(m.id);
                        setMemories((prev) => prev.filter((item) => item.id !== m.id));
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Failed to delete memory.');
                      }
                    }}
                    className="p-1 text-slate-500 hover:text-rose-400"
                    aria-label="Delete memory"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {tab === 'data' && (
        <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Security, Storage &amp; Supabase Cloud Sync
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Connected with <span className="font-mono text-slate-200">SUPABASE_URL</span> &amp; <span className="font-mono text-slate-200">SUPABASE_ANON_KEY</span>. Images compress automatically to low-KB WebP/JPEG URLs, and deletes sync cleanly to Supabase.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#070B14] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-blue-400" />
                <span className="text-xs font-semibold text-slate-100">
                  Supabase Database &amp; Storage ({supabaseStatus?.host || 'checking...'})
                </span>
              </div>
              <StatusLabel
                status={
                  supabaseStatus?.tablesReady && supabaseStatus?.bucketReady
                    ? 'connected'
                    : supabaseStatus?.configured
                    ? 'configuration_required'
                    : 'not_connected'
                }
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="p-2.5 rounded-lg border border-slate-800/80 bg-[#0B1222]">
                <div className="text-slate-400 text-[11px]">PostgreSQL Tables (21)</div>
                <div className={supabaseStatus?.tablesReady ? 'text-emerald-400 font-medium' : 'text-amber-300 font-medium'}>
                  {supabaseStatus?.tablesReady ? 'Ready & Syncing' : 'Run SQL Once'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-800/80 bg-[#0B1222]">
                <div className="text-slate-400 text-[11px]">Media Bucket (rahbar-media)</div>
                <div className={supabaseStatus?.bucketReady ? 'text-emerald-400 font-medium' : 'text-amber-300 font-medium'}>
                  {supabaseStatus?.bucketReady ? 'Active (Low-KB URLs)' : 'Created by SQL'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-800/80 bg-[#0B1222]">
                <div className="text-slate-400 text-[11px]">Last Cloud Sync</div>
                <div className="text-slate-200 font-mono text-[11px] truncate">
                  {supabaseStatus?.lastSyncAt
                    ? new Date(supabaseStatus.lastSyncAt).toLocaleTimeString()
                    : 'Waiting for SQL setup'}
                </div>
              </div>
            </div>

            {supabaseStatus?.lastError && (
              <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-lg p-2.5">
                {supabaseStatus.lastError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleCopySql}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
              >
                {sqlCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{sqlCopied ? 'Copied SQL' : 'Copy Supabase SQL'}</span>
              </button>

              <button
                type="button"
                onClick={async () => {
                  if (!supabaseSql) {
                    const res = await api.getSupabaseSql();
                    setSupabaseSql(res.sql);
                  }
                  setSqlExpanded((prev) => !prev);
                }}
                className="px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-200"
              >
                {sqlExpanded ? 'Hide SQL' : 'View SQL'}
              </button>

              <button
                type="button"
                onClick={handleSyncAllToSupabase}
                disabled={syncingSupabase}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-500/40 bg-emerald-950/30 hover:bg-emerald-950/50 text-xs font-medium text-emerald-300 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingSupabase ? 'animate-spin' : ''}`} />
                <span>{syncingSupabase ? 'Syncing...' : 'Sync All Data to Supabase'}</span>
              </button>
              {savedNotice && <span className="text-xs text-emerald-400">{savedNotice}</span>}
            </div>

            {sqlExpanded && supabaseSql && (
              <pre className="p-3 rounded-lg bg-[#05080F] border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-72">
                {supabaseSql}
              </pre>
            )}
          </div>

          <div className="pt-4 border-t border-slate-800/80 space-y-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-100">
                App Installation &amp; Auto-Updates
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                Install RAHBAR AI on your phone (9:16 standalone) or laptop/PC. New updates sync automatically whenever you launch the app.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <PWAInstallButton />
              <button
                type="button"
                onClick={handleExport}
                className="inline-flex items-center gap-2 px-4 py-2 min-h-[42px] rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-100"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Workspace JSON</span>
              </button>

              <button
                type="button"
                onClick={() => signOut()}
                className="inline-flex items-center gap-2 px-4 py-2 min-h-[42px] rounded-lg border border-rose-500/40 bg-rose-950/30 hover:bg-rose-950/50 text-xs font-medium text-rose-300"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
