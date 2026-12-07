import {
  Check,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Mic,
  Smartphone,
  Monitor,
  Square,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AuthenticatedImage } from '../components/common/AuthenticatedImage';
import { MarkdownRenderer } from '../components/common/MarkdownRenderer';
import { StatusLabel } from '../components/common/StatusLabel';
import { api, fileToBase64 } from '../services/api';
import { CreativeAspectRatio, CreativeJob } from '../types/rahbar';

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
  const [generating, setGenerating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
      if (file.size > 8 * 1024 * 1024) {
        setError(`${file.name} exceeds 8MB limit.`);
        continue;
      }
      const base64Data = await fileToBase64(file);
      const nextIndex = draftImages.length + added.length;
      added.push({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fileName: file.name,
        mimeType: file.type,
        base64Data,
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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setGenerating(true);
    setError(null);
    try {
      const res = await api.createCreativeJob({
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
      setPrompt('');
      draftImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
      setDraftImages([]);
      setSelectedJob(res.job);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create studio specification.');
    } finally {
      setGenerating(false);
    }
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
              Upload up to 4 reference images (pose, face, outfit, scene), choose 9:16 phone or 16:9 laptop ratio, and inspect Gemini multimodal visual direction &amp; previews.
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

            <button
              type="submit"
              disabled={generating || !prompt.trim()}
              className="md:col-span-3 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
            >
              <Layers className="w-4 h-4" />
              <span>{generating ? 'Analyzing & Drafting...' : 'Generate Preview & Spec'}</span>
            </button>
          </div>
        </form>

        {error && (
          <div className="p-3 rounded-lg border border-rose-500/30 bg-rose-950/30 text-xs text-rose-300">
            {error}
          </div>
        )}
      </section>

      {/* Studio History & Gemini-Style Preview */}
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
                <button
                  key={job.id}
                  type="button"
                  onClick={() => setSelectedJob(job)}
                  className={`w-full text-left p-3.5 transition-colors ${
                    selectedJob?.id === job.id ? 'bg-blue-600/10' : 'hover:bg-slate-800/40'
                  }`}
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
                    {job.referenceImages && job.referenceImages.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{job.referenceImages.length} ref image(s)</span>
                      </>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>

        <section className="lg:col-span-8 rounded-2xl border border-slate-800/90 bg-[#0B1222] p-4 sm:p-5 min-h-[420px]">
          {!selectedJob ? (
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
                    {selectedJob.modelUsed || 'gemini-4-hydrogen'}
                  </span>
                </div>

                {selectedJob.outputUrl ? (
                  <div
                    className={`mx-auto w-full rounded-xl overflow-hidden border border-slate-700/80 ${getAspectContainerClass(
                      selectedJob.aspectRatio
                    )}`}
                  >
                    <AuthenticatedImage
                      assetId={selectedJob.outputUrl.split('/').slice(-2, -1)[0]}
                      alt={selectedJob.prompt}
                      aspectClassName="w-full h-full"
                    />
                  </div>
                ) : (
                  <div className="space-y-3">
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
