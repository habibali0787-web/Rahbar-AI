import {
  Check,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Loader2,
  Mic,
  Monitor,
  RefreshCw,
  Smartphone,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AuthenticatedImage } from '../components/common/AuthenticatedImage';
import { MarkdownRenderer } from '../components/common/MarkdownRenderer';
import { StatusLabel } from '../components/common/StatusLabel';
import { api, compressImageForUpload, getAuthHeaders, notifyUnauthorized } from '../services/api';
import { CreativeAspectRatio, CreativeJob, CreativeReferenceAsset } from '../types/rahbar';

const MODALITY_SUBTYPES: Record<'image' | 'video' | 'audio', string[]> = {
  image: [
    'Image Generation',
    'Image Editing',
    'Poster Design',
    'Thumbnail Design',
    'Background Removal',
    'Image Variations',
  ],
  video: [
    'Text to Video',
    'Image to Video',
    'Script to Video',
    'Shorts Generation',
    'Reels Generation',
    'Subtitle Generation',
    'Video Editing',
  ],
  audio: [
    'Text to Speech',
    'Speech to Text',
    'Audio Transcription',
    'Voiceover',
  ],
};

const ASPECT_RATIOS: Array<{
  value: CreativeAspectRatio;
  label: string;
  hint: string;
  Icon: typeof Square;
}> = [
  { value: '9:16', label: '9:16', hint: 'Phone / Reels', Icon: Smartphone },
  { value: '16:9', label: '16:9', hint: 'Laptop / PC', Icon: Monitor },
  { value: '1:1', label: '1:1', hint: 'Square', Icon: Square },
  { value: '3:4', label: '3:4', hint: 'Portrait', Icon: Smartphone },
  { value: '4:3', label: '4:3', hint: 'Landscape', Icon: Monitor },
];

const DEFAULT_ROLE_LABELS = [
  'Image 1 · Pose / Layout Reference',
  'Image 2 · Face / Subject Reference',
  'Image 3 · Style / Outfit Reference',
  'Image 4 · Background Reference',
];

interface DraftReferenceImage {
  localId: string;
  fileName: string;
  mimeType: string;
  base64Data: string;
  previewUrl: string;
  roleLabel: string;
}

interface PendingPayload {
  modality: 'image' | 'video' | 'audio';
  subType: string;
  aspectRatio: CreativeAspectRatio;
  prompt: string;
  referenceImages: Array<{
    fileName: string;
    mimeType: string;
    roleLabel: string;
    base64Data: string;
  }>;
}

function getAspectContainerClass(ratio?: CreativeAspectRatio): string {
  switch (ratio) {
    case '9:16':
      return 'aspect-[9/16] max-w-[260px]';
    case '16:9':
      return 'aspect-video max-w-xl';
    case '3:4':
      return 'aspect-[3/4] max-w-[300px]';
    case '4:3':
      return 'aspect-[4/3] max-w-lg';
    case '1:1':
    default:
      return 'aspect-square max-w-[340px]';
  }
}

export function CreativeStudioView() {
  const [modality, setModality] = useState<'image' | 'video' | 'audio'>('image');
  const [subType, setSubType] = useState(MODALITY_SUBTYPES.image[0]);
  const [aspectRatio, setAspectRatio] = useState<CreativeAspectRatio>('9:16');
  const [prompt, setPrompt] = useState('');
  const [draftImages, setDraftImages] = useState<DraftReferenceImage[]>([]);
  const [jobs, setJobs] = useState<CreativeJob[]>([]);
  const [selectedJob, setSelectedJob] = useState<CreativeJob | null>(null);

  // Live streaming & creation state
  const [generating, setGenerating] = useState(false);
  const [liveStage, setLiveStage] = useState<string>('Creating...');
  const [liveStageKey, setLiveStageKey] = useState<'creating' | 'analyzing' | 'generating'>('creating');
  const [livePrompt, setLivePrompt] = useState<string>('');
  const [liveRatio, setLiveRatio] = useState<CreativeAspectRatio>('9:16');
  const [liveRefs, setLiveRefs] = useState<CreativeReferenceAsset[]>([]);
  const [liveStreamText, setLiveStreamText] = useState('');
  const [lastFailedPayload, setLastFailedPayload] = useState<PendingPayload | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadJobs = useCallback(async () => {
    try {
      const res = await api.getCreativeJobs();
      setJobs(res.jobs);
      setSelectedJob((prev) => prev || res.jobs[0] || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load studio jobs.');
    }
  }, []);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    return () => {
      draftImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
      abortRef.current?.abort();
    };
  }, [draftImages]);

  const handleModalityChange = (next: 'image' | 'video' | 'audio') => {
    setModality(next);
    setSubType(MODALITY_SUBTYPES[next][0]);
  };

  const handleUploadReferences = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setError(null);

    const remainingSlots = 4 - draftImages.length;
    if (remainingSlots <= 0) {
      setError('Maximum 4 reference images allowed per studio generation.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const picked = files.slice(0, remainingSlots);
    const added: DraftReferenceImage[] = [];

    for (const file of picked) {
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
        setError(`Unsupported image format: ${file.name}. Use PNG, JPG, or WebP.`);
        continue;
      }
      if (file.size > 12 * 1024 * 1024) {
        setError(`${file.name} exceeds 12MB limit.`);
        continue;
      }
      const compressed = await compressImageForUpload(file, 1080, 0.78);
      const nextIndex = draftImages.length + added.length;
      added.push({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fileName: compressed.fileName,
        mimeType: compressed.mimeType,
        base64Data: compressed.base64Data,
        previewUrl: URL.createObjectURL(file),
        roleLabel: DEFAULT_ROLE_LABELS[nextIndex] || `Image ${nextIndex + 1}`,
      });
    }

    if (added.length > 0) {
      setDraftImages((prev) => [...prev, ...added]);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleRemoveDraftImage = (localId: string) => {
    setDraftImages((prev) => {
      const target = prev.find((i) => i.localId === localId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.localId !== localId);
    });
  };

  const handleRoleLabelChange = (localId: string, roleLabel: string) => {
    setDraftImages((prev) =>
      prev.map((img) => (img.localId === localId ? { ...img, roleLabel } : img))
    );
  };

  const runStreamingGeneration = async (payload: PendingPayload) => {
    setGenerating(true);
    setError(null);
    setLastFailedPayload(null);
    setLiveStageKey('creating');
    setLiveStage(
      payload.referenceImages.length > 0
        ? 'Creating & uploading references...'
        : 'Creating studio specification...'
    );
    setLivePrompt(payload.prompt);
    setLiveRatio(payload.aspectRatio);
    setLiveRefs([]);
    setLiveStreamText('');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/workspace/creative/stream', {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        signal: controller.signal,
        body: JSON.stringify(payload),
      });

      if (!res.ok || !res.body) {
        if (res.status === 401) notifyUnauthorized();
        const errData = await res.json().catch(() => ({ error: 'Generation failed.' }));
        throw new Error(errData.error || 'Creative studio stream failed.');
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
          const line = block.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          const event = JSON.parse(line.slice(6));
          if (event.type === 'status') {
            if (event.stage) setLiveStageKey(event.stage);
            if (event.text) setLiveStage(event.text);
            if (Array.isArray(event.referenceImages)) setLiveRefs(event.referenceImages);
          } else if (event.type === 'chunk') {
            setLiveStageKey('generating');
            setLiveStage('Generating...');
            accumulated += event.text;
            setLiveStreamText(accumulated);
          } else if (event.type === 'error') {
            throw new Error(event.error);
          } else if (event.type === 'done' && event.job) {
            setPrompt('');
            draftImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
            setDraftImages([]);
            setSelectedJob(event.job);
            setLastFailedPayload(null);
            await loadJobs();
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Failed to create studio specification.');
        setLastFailedPayload(payload);
      }
    } finally {
      setGenerating(false);
      abortRef.current = null;
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || generating) return;
    await runStreamingGeneration({
      modality,
      subType,
      aspectRatio,
      prompt: prompt.trim(),
      referenceImages: draftImages.map((img) => ({
        fileName: img.fileName,
        mimeType: img.mimeType,
        roleLabel: img.roleLabel,
        base64Data: img.base64Data,
      })),
    });
  };

  const handleDownloadBrief = (job: CreativeJob) => {
    const blob = new Blob(
      [
        `# ${job.modality.toUpperCase()} - ${job.subType}\nAspect Ratio: ${
          job.aspectRatio || '1:1'
        }\nPrompt: ${job.prompt}\n\n${job.generatedBrief}`,
      ],
      { type: 'text/markdown;charset=utf-8' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rahbar-${job.modality}-${job.id.slice(0, 8)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyBrief = async (job: CreativeJob) => {
    try {
      await navigator.clipboard.writeText(job.generatedBrief);
      setCopiedId(job.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      setError('Clipboard copy is not permitted in this browser context.');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      setError(null);
      await api.deleteCreativeJob(jobId);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      if (selectedJob?.id === jobId) {
        setSelectedJob((prev) => {
          const next = jobs.find((j) => j.id !== jobId) || null;
          return prev?.id === jobId ? next : prev;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete studio job.');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5">
      {/* Studio Composer Card */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#0B1222] p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-100">
              Creative Studio
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Upload up to 4 reference images (pose, face, outfit, scene), choose 9:16 phone or 16:9 laptop ratio, and watch live streaming creation.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#070B14] border border-slate-800 self-start sm:self-auto">
            {[
              { id: 'image' as const, label: 'Image', Icon: ImageIcon },
              { id: 'video' as const, label: 'Video', Icon: Film },
              { id: 'audio' as const, label: 'Audio', Icon: Mic },
            ].map((tab) => {
              const Icon = tab.Icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleModalityChange(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    modality === tab.id
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Reference Images Upload Bar */}
        <div className="rounded-xl border border-slate-800/90 bg-[#070B14] p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-slate-200">
                Reference Images ({draftImages.length}/4)
              </div>
              <div className="text-[11px] text-slate-400">
                Attach Image 1 (Pose / Scene), Image 2 (Face / Subject), or style references for Gemini to analyze.
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              onChange={handleUploadReferences}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={draftImages.length >= 4 || generating}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[42px] rounded-lg border border-blue-500/40 bg-blue-600/15 hover:bg-blue-600/25 disabled:opacity-40 text-xs font-medium text-blue-300 whitespace-nowrap"
            >
              <ImagePlus className="w-4 h-4" />
              <span>Upload Reference Images</span>
            </button>
          </div>

          {draftImages.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
              {draftImages.map((img, index) => (
                <div
                  key={img.localId}
                  className="rounded-xl border border-slate-800 bg-[#0B1222] overflow-hidden flex flex-col"
                >
                  <div className="relative aspect-square bg-slate-950">
                    <img
                      src={img.previewUrl}
                      alt={img.fileName}
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveDraftImage(img.localId)}
                      aria-label={`Remove ${img.fileName}`}
                      className="absolute top-1.5 right-1.5 p-1.5 rounded-lg bg-slate-950/85 border border-slate-700 text-slate-200 hover:text-rose-300"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded bg-slate-950/85 text-[10px] font-mono text-blue-300">
                      Image {index + 1}
                    </span>
                  </div>
                  <div className="p-2">
                    <input
                      type="text"
                      value={img.roleLabel}
                      onChange={(e) => handleRoleLabelChange(img.localId, e.target.value)}
                      placeholder="Role (e.g. Pose reference)"
                      className="w-full px-2 py-1 rounded bg-[#070B14] border border-slate-800 text-[11px] text-slate-200 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Aspect Ratio + Prompt Controls */}
        <form onSubmit={handleCreate} className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-400 mr-1">Frame Ratio:</span>
            {ASPECT_RATIOS.map((ar) => {
              const Icon = ar.Icon;
              const active = aspectRatio === ar.value;
              return (
                <button
                  key={ar.value}
                  type="button"
                  onClick={() => setAspectRatio(ar.value)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'border-blue-500 bg-blue-600/15 text-blue-300'
                      : 'border-slate-800 bg-[#070B14] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{ar.label}</span>
                  <span className="text-[10px] text-slate-400 hidden sm:inline">
                    · {ar.hint}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <select
              value={subType}
              onChange={(e) => setSubType(e.target.value)}
              className="md:col-span-3 px-3 py-2.5 min-h-[44px] rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200"
            >
              {MODALITY_SUBTYPES[modality].map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`Describe your ${subType.toLowerCase()} concept (e.g. combine Image 1 pose + Image 2 face)...`}
              required
              className="md:col-span-6 px-3.5 py-2.5 min-h-[44px] rounded-lg bg-[#070B14] border border-slate-800 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />

            {generating ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="md:col-span-3 inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium whitespace-nowrap"
              >
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Stop ({liveStageKey === 'creating' ? 'Creating...' : liveStageKey === 'analyzing' ? 'Analyzing...' : 'Generating...'})</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!prompt.trim()}
                className="md:col-span-3 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
              >
                <Layers className="w-4 h-4" />
                <span>Generate Preview &amp; Spec</span>
              </button>
            )}
          </div>
        </form>

        {error && (
          <div className="p-3.5 rounded-xl border border-rose-500/30 bg-rose-950/30 text-xs text-rose-300 flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            {lastFailedPayload && !generating && (
              <button
                type="button"
                onClick={() => runStreamingGeneration(lastFailedPayload)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-white text-xs font-medium whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Now</span>
              </button>
            )}
          </div>
        )}
      </section>

      {/* Studio History & Gemini-Style Live Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <aside className="lg:col-span-4 rounded-2xl border border-slate-800/90 bg-[#0B1222] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800/80 text-xs font-semibold text-slate-200">
            Generation History ({jobs.length})
          </div>
          <div className="divide-y divide-slate-800/60 max-h-[320px] lg:max-h-[620px] overflow-y-auto">
            {jobs.length === 0 ? (
              <div className="p-6 text-xs text-slate-400 text-center">
                No studio jobs created yet. Upload reference images above or enter a creative prompt.
              </div>
            ) : (
              jobs.map((job) => (
                <div
                  key={job.id}
                  className={`flex items-start justify-between gap-2 p-3.5 transition-colors ${
                    !generating && selectedJob?.id === job.id
                      ? 'bg-blue-600/10'
                      : 'hover:bg-slate-800/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedJob(job)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-200 capitalize truncate">
                        {job.modality} · {job.subType}
                      </span>
                      <StatusLabel status={job.status} />
                    </div>
                    <p className="text-xs text-slate-400 truncate mt-1">{job.prompt}</p>
                    <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-500 font-mono">
                      <span>{job.aspectRatio || '1:1'}</span>
                      {typeof job.sizeKb === 'number' && job.sizeKb > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{job.sizeKb} KB</span>
                        </>
                      )}
                      {job.referenceImages && job.referenceImages.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{job.referenceImages.length} ref</span>
                        </>
                      )}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteJob(job.id)}
                    aria-label="Delete studio job"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>

        <section className="lg:col-span-8 rounded-2xl border border-slate-800/90 bg-[#0B1222] p-4 sm:p-5 min-h-[420px]">
          {generating ? (
            <div className="space-y-5">
              {/* Live Creation Progress Strip */}
              <div className="rounded-xl border border-blue-500/35 bg-blue-950/20 p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 text-sm font-medium text-blue-200">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
                    <span>{liveStage}</span>
                  </div>
                  <span className="text-[11px] font-mono text-blue-300">
                    {liveRatio}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  {[
                    { key: 'creating', label: '1. Creating' },
                    { key: 'analyzing', label: '2. Analyzing' },
                    { key: 'generating', label: '3. Generating' },
                  ].map((step, i) => {
                    const order = ['creating', 'analyzing', 'generating'];
                    const activeIdx = order.indexOf(liveStageKey);
                    const done = i < activeIdx;
                    const active = i === activeIdx;
                    return (
                      <div
                        key={step.key}
                        className={`px-2.5 py-1.5 rounded-lg border text-center font-medium transition-colors ${
                          active
                            ? 'border-blue-500 bg-blue-600/20 text-blue-200'
                            : done
                            ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                            : 'border-slate-800 bg-[#070B14] text-slate-500'
                        }`}
                      >
                        {step.label}
                      </div>
                    );
                  })}
                </div>

                {livePrompt && (
                  <p className="text-xs text-slate-300 break-words">
                    {livePrompt}
                  </p>
                )}
              </div>

              {liveRefs.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {liveRefs.map((ref, idx) => (
                    <div
                      key={ref.assetId}
                      className="rounded-xl border border-slate-800 bg-[#070B14] overflow-hidden"
                    >
                      <AuthenticatedImage
                        assetId={ref.assetId}
                        alt={ref.roleLabel || ref.fileName}
                        fileName={ref.fileName}
                        aspectClassName="aspect-square"
                      />
                      <div className="px-2.5 py-2 text-[11px] text-slate-300 truncate border-t border-slate-800/80">
                        {ref.roleLabel || `Image ${idx + 1}`}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="rounded-xl border border-slate-800/80 bg-[#070B14]/70 p-4 min-h-[180px]">
                {liveStreamText ? (
                  <MarkdownRenderer content={liveStreamText} />
                ) : (
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
                    <span>{liveStage}</span>
                  </div>
                )}
              </div>
            </div>
          ) : !selectedJob ? (
            <div className="h-64 flex flex-col items-center justify-center text-xs text-slate-400 text-center px-4">
              Select a Creative Studio item to inspect its reference images, target ratio frame, and Gemini production specification.
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-800/80">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-1 text-xs">
                    <span className="font-medium text-blue-400 uppercase">
                      {selectedJob.modality} · {selectedJob.subType}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="font-mono text-slate-300">
                      {selectedJob.aspectRatio || '1:1'}
                    </span>
                    <StatusLabel status={selectedJob.status} />
                  </div>
                  <h3 className="font-display text-base font-semibold text-slate-100 break-words">
                    {selectedJob.prompt}
                  </h3>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopyBrief(selectedJob)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-200 whitespace-nowrap"
                  >
                    {copiedId === selectedJob.id ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedId === selectedJob.id ? 'Copied' : 'Copy Spec'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadBrief(selectedJob)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-200 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteJob(selectedJob.id)}
                    aria-label="Delete studio item"
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg border border-rose-500/30 hover:bg-rose-950/40 text-xs text-rose-300 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>

              {/* Uploaded Reference Images Preview Grid */}
              {selectedJob.referenceImages && selectedJob.referenceImages.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-xs font-medium text-slate-300">
                    Uploaded Reference Inputs ({selectedJob.referenceImages.length})
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {selectedJob.referenceImages.map((ref, idx) => (
                      <div
                        key={ref.assetId}
                        className="rounded-xl border border-slate-800 bg-[#070B14] overflow-hidden"
                      >
                        <AuthenticatedImage
                          assetId={ref.assetId}
                          directUrl={ref.url}
                          alt={ref.roleLabel || ref.fileName}
                          fileName={ref.fileName}
                          aspectClassName="aspect-square"
                        />
                        <div className="px-2.5 py-2 text-[11px] text-slate-300 truncate border-t border-slate-800/80">
                          {ref.roleLabel || `Image ${idx + 1}`}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Gemini-Style Preview Canvas */}
              <div className="rounded-xl border border-slate-800 bg-[#070B14] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-200">
                    Studio Canvas Preview ({selectedJob.aspectRatio || '1:1'})
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {selectedJob.modelUsed || 'gemini-3.5-flash-lite'}
                    {selectedJob.sizeKb ? ` · ${selectedJob.sizeKb} KB` : ''}
                  </span>
                </div>

                {selectedJob.outputUrl ? (
                  <div className="space-y-2">
                    <div
                      className={`mx-auto w-full rounded-xl overflow-hidden border border-slate-700/80 ${getAspectContainerClass(
                        selectedJob.aspectRatio
                      )}`}
                    >
                      <AuthenticatedImage
                        directUrl={selectedJob.outputUrl}
                        assetId={selectedJob.id}
                        alt={selectedJob.prompt}
                        fileName={`rahbar-studio-${selectedJob.id.slice(0, 8)}.svg`}
                        aspectClassName="w-full h-full"
                      />
                    </div>
                    {/^https?:\/\//i.test(selectedJob.outputUrl) && (
                      <div className="text-[11px] text-center text-emerald-400 font-mono truncate">
                        Supabase URL: {selectedJob.outputUrl}
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    className={`mx-auto w-full rounded-xl border border-dashed border-slate-700 bg-gradient-to-b from-[#0B1222] to-[#070B14] p-4 flex flex-col items-center justify-center text-center ${getAspectContainerClass(
                      selectedJob.aspectRatio
                    )}`}
                  >
                    <ImageIcon className="w-7 h-7 text-blue-400/80 mb-2" />
                    <div className="text-xs font-medium text-slate-200">
                      {selectedJob.aspectRatio || '1:1'} Target Frame
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1 max-w-[220px] leading-relaxed">
                      Photorealistic pixel rendering requires a billing-enabled Gemini API key ({selectedJob.providerRequired}).
                    </p>
                  </div>
                )}
              </div>

              {/* Gemini Multimodal Reference Analysis & Prompt Blueprint */}
              <div className="rounded-xl border border-slate-800/80 bg-[#070B14]/60 p-4">
                <MarkdownRenderer content={selectedJob.generatedBrief} />
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
