import { Calendar, Send, Share2, Trash2 } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { StatusLabel } from '../components/common/StatusLabel';
import { api } from '../services/api';
import { ConnectedAccount, SocialDraft } from '../types/rahbar';

const PLATFORMS: Array<{ id: SocialDraft['platform']; label: string }> = [
  { id: 'youtube', label: 'YouTube' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'whatsapp', label: 'WhatsApp Business' },
  { id: 'telegram', label: 'Telegram' },
];

export function SocialMediaView() {
  const [drafts, setDrafts] = useState<SocialDraft[]>([]);
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [platform, setPlatform] = useState<SocialDraft['platform']>('instagram');
  const [targetAccountId, setTargetAccountId] = useState<string>('');
  const [topic, setTopic] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');
  const [generating, setGenerating] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [socialRes, appsRes] = await Promise.all([
        api.getSocialDrafts(),
        api.getConnectedApps(),
      ]);
      setDrafts(socialRes.drafts);
      setAccounts(appsRes.accounts);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to load social workspace.');
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const platformAccounts = useMemo(
    () =>
      accounts.filter(
        (a) =>
          a.providerKey === platform &&
          (a.status === 'connected' || a.status === 'linked')
      ),
    [accounts, platform]
  );

  useEffect(() => {
    if (platformAccounts.length > 0) {
      const stillValid = platformAccounts.some((a) => a.id === targetAccountId);
      if (!stillValid) {
        const primary = platformAccounts.find((a) => a.isPrimary) || platformAccounts[0];
        setTargetAccountId(primary.id);
      }
    } else {
      setTargetAccountId('');
    }
  }, [platformAccounts, targetAccountId]);

  const handleGenerateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic.trim()) return;
    setGenerating(true);
    setFeedback(null);
    try {
      await api.generateSocialDraft({
        platform,
        accountId: targetAccountId || null,
        topic: topic.trim(),
        scheduledFor: scheduledFor || null,
      });
      setTopic('');
      setScheduledFor('');
      await loadData();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to generate social draft.');
    } finally {
      setGenerating(false);
    }
  };

  const handlePublish = async (id: string) => {
    setFeedback(null);
    try {
      await api.publishSocialDraft(id);
      await loadData();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Publishing blocked.');
      await loadData();
    }
  };

  const handleDeleteDraft = async (id: string) => {
    setFeedback(null);
    try {
      await api.deleteSocialDraft(id);
      setDrafts((prev) => prev.filter((d) => d.id !== id));
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to delete draft.');
    }
  };

  const socialCards = useMemo(() => {
    const added = accounts.filter(
      (a) =>
        ['youtube', 'instagram', 'facebook', 'whatsapp', 'telegram'].includes(
          a.providerKey
        ) &&
        (a.status === 'connected' || a.status === 'linked')
    );
    const missing = PLATFORMS.filter(
      (p) => !added.some((a) => a.providerKey === p.id)
    ).map((p) => ({
      id: p.id,
      title: p.label,
      subtitle: 'No account added',
      status: 'not_connected' as const,
    }));
    return [
      ...added.map((a) => ({
        id: a.id,
        title: a.accountLabel || a.providerName,
        subtitle: `${a.providerName}${a.handle ? ` · ${a.handle}` : ''}`,
        status: a.status,
      })),
      ...missing,
    ];
  }, [accounts]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Connected Platforms & Multi-Account Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {socialCards.map((card) => (
          <div
            key={card.id}
            className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-3.5"
          >
            <div className="text-xs font-medium text-slate-100 truncate">
              {card.title}
            </div>
            <div className="text-[11px] text-slate-500 truncate mb-1.5">
              {card.subtitle}
            </div>
            <StatusLabel status={card.status} />
          </div>
        ))}
      </section>

      {/* AI Content Draft Generator */}
      <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] p-5">
        <h2 className="font-display text-base font-semibold text-slate-100 mb-1">
          Social Content & Caption Generator
        </h2>
        <p className="text-xs text-slate-400 mb-4">
          Powered by Google Gemini. Target any connected YouTube or Instagram account, generate captions and hashtags, and approve before publishing.
        </p>

        <form onSubmit={handleGenerateDraft} className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <select
            value={platform}
            onChange={(e) => setPlatform(e.target.value as SocialDraft['platform'])}
            className="md:col-span-2 px-3 py-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200"
          >
            {PLATFORMS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>

          <select
            value={targetAccountId}
            onChange={(e) => setTargetAccountId(e.target.value)}
            aria-label="Target social account"
            className="md:col-span-2 px-3 py-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200"
          >
            {platformAccounts.length === 0 ? (
              <option value="">Default ({platform})</option>
            ) : (
              platformAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.accountLabel || acc.handle || acc.providerName}
                </option>
              ))
            )}
          </select>

          <input
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="Campaign topic or announcement..."
            required
            className="md:col-span-4 px-3.5 py-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-sm text-slate-100 placeholder-slate-500"
          />
          <input
            type="datetime-local"
            value={scheduledFor}
            onChange={(e) => setScheduledFor(e.target.value)}
            className="md:col-span-2 px-3 py-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200"
          />
          <button
            type="submit"
            disabled={generating || !topic.trim()}
            className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span>{generating ? 'Drafting...' : 'Generate Draft'}</span>
          </button>
        </form>

        {feedback && (
          <div className="mt-3 p-3 rounded-lg border border-amber-500/30 bg-amber-950/20 text-xs text-amber-200">
            {feedback}
          </div>
        )}
      </section>

      {/* Drafts & Publishing Queue */}
      <section className="rounded-xl border border-slate-800/90 bg-[#0B1222] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 text-sm font-display font-semibold text-slate-100">
          Content Drafts & Approval Queue ({drafts.length})
        </div>
        <div className="divide-y divide-slate-800/70">
          {drafts.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              No social drafts yet. Generate a draft above.
            </div>
          ) : (
            drafts.map((draft) => (
              <div key={draft.id} className="p-5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-xs font-semibold uppercase text-blue-400">
                      {draft.platform}
                    </span>
                    {draft.accountLabel && (
                      <span className="text-xs font-mono text-slate-400">
                        ({draft.accountLabel})
                      </span>
                    )}
                    <span className="text-sm font-medium text-slate-100">
                      {draft.title}
                    </span>
                    <StatusLabel status={draft.status} />
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handlePublish(draft.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Approve & Publish</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteDraft(draft.id)}
                      aria-label="Delete social draft"
                      className="p-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
                  {draft.caption}
                </p>

                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                  {draft.hashtags.length > 0 && (
                    <span>{draft.hashtags.map((h) => `#${h}`).join(' ')}</span>
                  )}
                  {draft.scheduledFor && (
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Calendar className="w-3 h-3" />
                      {new Date(draft.scheduledFor).toLocaleString()}
                    </span>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
