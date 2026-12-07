import {
  Check,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusLabel } from '../components/common/StatusLabel';
import { api } from '../services/api';
import { ConnectedAccount } from '../types/rahbar';

const PLATFORM_OPTIONS: Array<{
  key: string;
  label: string;
  category: 'social' | 'communication' | 'productivity';
  handlePlaceholder: string;
  urlPlaceholder: string;
  tokenHint: string;
}> = [
  {
    key: 'youtube',
    label: 'YouTube Channel',
    category: 'social',
    handlePlaceholder: '@yourchannel',
    urlPlaceholder: 'https://www.youtube.com/@yourchannel',
    tokenHint: 'Optional YouTube OAuth Access Token (verified via YouTube Data API v3)',
  },
  {
    key: 'instagram',
    label: 'Instagram Account',
    category: 'social',
    handlePlaceholder: '@your_instagram',
    urlPlaceholder: 'https://www.instagram.com/your_instagram/',
    tokenHint: 'Optional Instagram Graph API Access Token (verified live via graph.instagram.com)',
  },
  {
    key: 'facebook',
    label: 'Facebook Page',
    category: 'social',
    handlePlaceholder: '@yourpage',
    urlPlaceholder: 'https://www.facebook.com/yourpage',
    tokenHint: 'Optional Meta Graph API Token',
  },
  {
    key: 'whatsapp',
    label: 'WhatsApp Business',
    category: 'communication',
    handlePlaceholder: '+1 555 123 4567',
    urlPlaceholder: 'https://wa.me/15551234567',
    tokenHint: 'Optional WhatsApp Cloud API Token',
  },
  {
    key: 'telegram',
    label: 'Telegram Bot / Channel',
    category: 'communication',
    handlePlaceholder: '@yourchannel or @yourbot',
    urlPlaceholder: 'https://t.me/yourchannel',
    tokenHint: 'Optional Telegram Bot Token (verified live via api.telegram.org)',
  },
  {
    key: 'gmail',
    label: 'Gmail / Google Account',
    category: 'communication',
    handlePlaceholder: 'you@gmail.com',
    urlPlaceholder: 'https://mail.google.com',
    tokenHint: 'Optional Google OAuth Access Token',
  },
  {
    key: 'x',
    label: 'X (Twitter)',
    category: 'social',
    handlePlaceholder: '@yourhandle',
    urlPlaceholder: 'https://x.com/yourhandle',
    tokenHint: 'Optional X API Bearer / OAuth Token',
  },
  {
    key: 'linkedin',
    label: 'LinkedIn',
    category: 'social',
    handlePlaceholder: 'your-profile',
    urlPlaceholder: 'https://www.linkedin.com/in/your-profile',
    tokenHint: 'Optional LinkedIn OAuth Access Token',
  },
  {
    key: 'tiktok',
    label: 'TikTok',
    category: 'social',
    handlePlaceholder: '@yourtiktok',
    urlPlaceholder: 'https://www.tiktok.com/@yourtiktok',
    tokenHint: 'Optional TikTok OAuth Access Token',
  },
  {
    key: 'threads',
    label: 'Threads',
    category: 'social',
    handlePlaceholder: '@yourthreads',
    urlPlaceholder: 'https://www.threads.net/@yourthreads',
    tokenHint: 'Optional Threads API Token',
  },
  {
    key: 'discord',
    label: 'Discord',
    category: 'communication',
    handlePlaceholder: 'username',
    urlPlaceholder: 'https://discord.com',
    tokenHint: 'Optional Discord Bot / Webhook Token',
  },
  {
    key: 'github',
    label: 'GitHub',
    category: 'productivity',
    handlePlaceholder: '@username',
    urlPlaceholder: 'https://github.com/username',
    tokenHint: 'Optional GitHub Personal Access Token (verified via api.github.com)',
  },
  {
    key: 'custom',
    label: 'Other / Custom Account',
    category: 'social',
    handlePlaceholder: '@handle or account ID',
    urlPlaceholder: 'https://example.com/your-profile',
    tokenHint: 'Optional API / OAuth Token (stored server-side only)',
  },
];

export function ConnectedAppsView() {
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add account form modal state
  const [showAddForm, setShowAddForm] = useState(false);
  const [providerKey, setProviderKey] = useState('youtube');
  const [customProviderName, setCustomProviderName] = useState('');
  const [category, setCategory] = useState<'social' | 'communication' | 'productivity'>('social');
  const [accountLabel, setAccountLabel] = useState('');
  const [handle, setHandle] = useState('');
  const [profileUrl, setProfileUrl] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [saving, setSaving] = useState(false);

  // Token upgrade modal for an existing account
  const [tokenTarget, setTokenTarget] = useState<ConnectedAccount | null>(null);
  const [upgradeToken, setUpgradeToken] = useState('');
  const [verifyingId, setVerifyingId] = useState<string | null>(null);

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getConnectedApps();
      setAccounts(res.accounts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to verify connected integrations.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAccounts();
  }, [loadAccounts]);

  const openAddFor = (key: string) => {
    const opt = PLATFORM_OPTIONS.find((p) => p.key === key) || PLATFORM_OPTIONS[0];
    setProviderKey(opt.key);
    setCategory(opt.category);
    setCustomProviderName('');
    setAccountLabel('');
    setHandle('');
    setProfileUrl('');
    setAccessToken('');
    setError(null);
    setShowAddForm(true);
  };

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountLabel.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.addConnectedAccount({
        providerKey,
        customProviderName: providerKey === 'custom' ? customProviderName.trim() : undefined,
        category,
        accountLabel: accountLabel.trim(),
        handle: handle.trim(),
        profileUrl: profileUrl.trim(),
        accessToken: accessToken.trim() || undefined,
      });
      setShowAddForm(false);
      setNotice(
        res.account.status === 'connected'
          ? `Connected & verified "${res.account.accountLabel}".`
          : `Added "${res.account.accountLabel}" (${res.account.providerName}).`
      );
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add account.');
    } finally {
      setSaving(false);
    }
  };

  const handleUpgradeToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenTarget || !upgradeToken.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.connectAccountToken(tokenTarget.id, upgradeToken.trim());
      setTokenTarget(null);
      setUpgradeToken('');
      setNotice(`Live API verified & connected for ${res.account.accountLabel || res.account.providerName}.`);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Token verification failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyOne = async (id: string) => {
    setVerifyingId(id);
    setError(null);
    try {
      await api.verifyConnectedAccount(id);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleSetPrimary = async (id: string) => {
    setError(null);
    try {
      await api.updateConnectedAccount(id, { isPrimary: true });
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to set primary account.');
    }
  };

  const handleRemove = async (acc: ConnectedAccount) => {
    setError(null);
    setNotice(null);
    try {
      await api.removeConnectedAccount(acc.id);
      setNotice(`Removed ${acc.accountLabel || acc.providerName}.`);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove account.');
    }
  };

  const activePlatformMeta =
    PLATFORM_OPTIONS.find((p) => p.key === providerKey) || PLATFORM_OPTIONS[0];

  const categories: Array<{ key: ConnectedAccount['category']; title: string }> = [
    { key: 'ai', title: 'AI Engine (Google Gemini & Google Search)' },
    { key: 'database', title: 'Database & Persistence (Supabase)' },
    { key: 'social', title: 'YouTube, Instagram & Social Accounts' },
    { key: 'communication', title: 'Communication & Messaging Accounts' },
    { key: 'productivity', title: 'Other Connected Accounts' },
  ];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Header & Quick Add Actions */}
      <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Connected Accounts & Integrations
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Add your YouTube channel, multiple Instagram accounts, and other social or messaging accounts. Tokens stay isolated on the server.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openAddFor('youtube')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5 text-rose-400" />
            <span>Add YouTube</span>
          </button>
          <button
            type="button"
            onClick={() => openAddFor('instagram')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5 text-pink-400" />
            <span>Add Instagram</span>
          </button>
          <button
            type="button"
            onClick={() => openAddFor('custom')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Other Account</span>
          </button>
          <button
            type="button"
            onClick={loadAccounts}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-300 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Verify All</span>
          </button>
        </div>
      </section>

      {error && (
        <div className="p-3.5 rounded-xl border border-rose-500/30 bg-rose-950/30 text-xs text-rose-300 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-300 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-950/30 text-xs text-emerald-300 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-300 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Add Account Form Panel */}
      {showAddForm && (
        <section className="rounded-xl border border-blue-500/40 bg-[#0B1222] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-100">
                Add & Connect Account
              </h3>
              <p className="text-xs text-slate-400">
                Link a channel/profile immediately or paste an OAuth/API token for live API verification.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleAddAccount} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Platform
              </label>
              <select
                value={providerKey}
                onChange={(e) => {
                  const next = e.target.value;
                  setProviderKey(next);
                  const found = PLATFORM_OPTIONS.find((p) => p.key === next);
                  if (found) setCategory(found.category);
                }}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
              >
                {PLATFORM_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {providerKey === 'custom' ? (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Platform Name
                </label>
                <input
                  type="text"
                  value={customProviderName}
                  onChange={(e) => setCustomProviderName(e.target.value)}
                  placeholder="e.g., Snapchat, Pinterest, Notion, Blog"
                  required
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Account Name / Label
                </label>
                <input
                  type="text"
                  value={accountLabel}
                  onChange={(e) => setAccountLabel(e.target.value)}
                  placeholder="e.g., My Main YouTube, Brand Instagram, Second IG"
                  required
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
                />
              </div>
            )}

            {providerKey === 'custom' && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Account Name / Label
                </label>
                <input
                  type="text"
                  value={accountLabel}
                  onChange={(e) => setAccountLabel(e.target.value)}
                  placeholder="e.g., My Creator Account"
                  required
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Username / Handle
              </label>
              <input
                type="text"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder={activePlatformMeta.handlePlaceholder}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Channel / Profile URL (Optional)
              </label>
              <input
                type="url"
                value={profileUrl}
                onChange={(e) => setProfileUrl(e.target.value)}
                placeholder={activePlatformMeta.urlPlaceholder}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                OAuth / API Access Token (Optional — leave blank to link profile only)
              </label>
              <input
                type="password"
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder={activePlatformMeta.tokenHint}
                autoComplete="off"
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100 font-mono"
              />
              <p className="text-[11px] text-slate-500 mt-1 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>
                  Tokens are verified live against the official platform API and stored only on the server (never sent back to the browser).
                </span>
              </p>
            </div>

            <div className="md:col-span-2 flex justify-end gap-2 pt-2 border-t border-slate-800/70">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="px-4 py-2 rounded-lg border border-slate-700 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || !accountLabel.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{saving ? 'Connecting...' : accessToken.trim() ? 'Verify & Connect' : 'Add Account'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Token Upgrade Inline Panel */}
      {tokenTarget && (
        <section className="rounded-xl border border-emerald-500/40 bg-[#0B1222] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-100">
                Connect API / OAuth Token for {tokenTarget.accountLabel || tokenTarget.providerName}
              </h3>
              <p className="text-xs text-slate-400">
                Paste an official {tokenTarget.providerName} access token to verify and enable live API publishing.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setTokenTarget(null);
                setUpgradeToken('');
              }}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <form onSubmit={handleUpgradeToken} className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="password"
              value={upgradeToken}
              onChange={(e) => setUpgradeToken(e.target.value)}
              placeholder={`Paste ${tokenTarget.providerName} access token...`}
              required
              autoComplete="off"
              className="flex-1 px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-100 font-mono"
            />
            <button
              type="submit"
              disabled={saving || !upgradeToken.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{saving ? 'Verifying...' : 'Verify & Connect'}</span>
            </button>
          </form>
        </section>
      )}

      {/* Account Categories */}
      {categories.map((cat) => {
        const items = accounts.filter((a) => a.category === cat.key);
        if (items.length === 0) return null;
        return (
          <section key={cat.key} className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-200">
                {cat.title}
              </h3>
              {cat.key === 'social' && (
                <button
                  type="button"
                  onClick={() => openAddFor('instagram')}
                  className="text-xs text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add another social account</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {items.map((acc) => {
                const isSystem = acc.providerKey === 'gemini' || acc.providerKey === 'supabase';
                return (
                  <div
                    key={acc.id}
                    className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-4 flex flex-col justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-sm font-semibold text-slate-100 truncate">
                              {acc.accountLabel || acc.providerName}
                            </span>
                            {acc.isPrimary && !isSystem && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-amber-300">
                                <Star className="w-3 h-3 fill-amber-300" />
                                Primary
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                            <span>{acc.providerName}</span>
                            {acc.handle && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-slate-300">{acc.handle}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <StatusLabel status={acc.status} />
                      </div>

                      <p className="text-xs text-slate-400 mt-2.5 leading-relaxed">
                        {acc.details}
                      </p>

                      {acc.profileUrl && (
                        <a
                          href={acc.profileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-2 inline-flex items-center gap-1 text-[11px] font-mono text-blue-400 hover:text-blue-300 truncate max-w-full"
                        >
                          <span className="truncate">{acc.profileUrl}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      )}
                    </div>

                    <div className="pt-2.5 border-t border-slate-800/70 space-y-2">
                      <div className="text-[11px] font-mono text-slate-500 truncate">
                        Scopes: {acc.scopes.join(', ')}
                      </div>

                      {!isSystem && (
                        <div className="flex flex-wrap items-center gap-2">
                          {acc.status === 'not_connected' ? (
                            <button
                              type="button"
                              onClick={() => openAddFor(acc.providerKey)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-[11px] font-medium text-white"
                            >
                              <Plus className="w-3 h-3" />
                              <span>Add & Connect</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setTokenTarget(acc);
                                  setUpgradeToken('');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 hover:bg-slate-800 text-[11px] text-slate-200"
                              >
                                <KeyRound className="w-3 h-3 text-emerald-400" />
                                <span>{acc.hasCredentials ? 'Update Token' : 'Connect Token'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleVerifyOne(acc.id)}
                                disabled={verifyingId === acc.id}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-800 hover:bg-slate-800 text-[11px] text-slate-300"
                              >
                                <RefreshCw
                                  className={`w-3 h-3 ${verifyingId === acc.id ? 'animate-spin' : ''}`}
                                />
                                <span>Verify</span>
                              </button>
                              {!acc.isPrimary && (
                                <button
                                  type="button"
                                  onClick={() => handleSetPrimary(acc.id)}
                                  className="px-2 py-1 rounded-md border border-slate-800 hover:bg-slate-800 text-[11px] text-slate-300"
                                >
                                  Set Primary
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleRemove(acc)}
                                className="ml-auto p-1 rounded-md text-slate-500 hover:text-rose-400"
                                aria-label="Remove account"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      )}

                      {acc.providerKey === 'supabase' && (
                        <button
                          type="button"
                          onClick={() => handleVerifyOne(acc.id)}
                          disabled={verifyingId === acc.id}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 hover:bg-slate-800 text-[11px] text-slate-200"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${verifyingId === acc.id ? 'animate-spin' : ''}`}
                          />
                          <span>Test Supabase Connection</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
