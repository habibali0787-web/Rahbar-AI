import express from 'express';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { MediaAsset } from '../../src/types/rahbar.ts';
import { verifySupabaseConnection } from '../config/env.ts';
import {
  deleteAccountSecret,
  getAccountSecret,
  normalizeAccountUrl,
  setAccountSecret,
  verifyProviderToken,
  verifyPublicYouTubeChannel,
} from '../services/accountVerifier.ts';
import {
  generateGeminiCreativeSpec,
  generateGeminiText,
  runGroundedResearch,
  streamGeminiCreativeSpec,
  streamGroundedResearch,
} from '../services/ai/geminiAdapter.ts';
import { AuthenticatedRequest, requireAuth } from '../services/auth.ts';
import {
  getDb,
  recordAuditLog,
  saveDb,
  syncConnectedAccountsForUser,
  syncFullUserWorkspace,
  UPLOADS_DIR,
} from '../services/database.ts';
import {
  checkSupabaseSyncHealth,
  deleteFromSupabaseStorage,
  getSupabaseSetupSql,
  mapCommDraftRow,
  mapConnectedAccountRow,
  mapContactRow,
  mapCreativeJobRow,
  mapMediaAssetRow,
  mapMemoryRow,
  mapNotificationRow,
  mapProjectRow,
  mapResearchRow,
  mapSocialDraftRow,
  queueSupabaseDelete,
  queueSupabaseUpsert,
  uploadToSupabaseStorage,
} from '../services/supabaseSync.ts';

const router = express.Router();
router.use(requireAuth);

// ─── Projects ─────────────────────────────────────────────────────────────────

router.get('/projects', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ projects: db.projects.filter((p) => p.userId === req.user!.id) });
});

router.post('/projects', (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    name: z.string().min(1).max(120),
    description: z.string().max(1000).optional().default(''),
    color: z.string().max(20).optional().default('#3B82F6'),
    systemContext: z.string().max(2000).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid project details.' });
  const db = getDb();
  const now = new Date().toISOString();
  const project = {
    id: uuidv4(),
    userId: req.user!.id,
    ...parsed.data,
    status: 'active' as const,
    createdAt: now,
    updatedAt: now,
  };
  db.projects.unshift(project);
  saveDb();
  queueSupabaseUpsert('projects', req.user!.id, mapProjectRow(project));
  res.status(201).json({ project });
});

router.delete('/projects/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.projects.findIndex(
    (p) => p.id === req.params.id && p.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'Project not found.' });
  db.projects.splice(idx, 1);
  saveDb();
  queueSupabaseDelete('projects', req.user!.id, 'id', req.params.id);
  res.json({ ok: true });
});

// ─── Files & Storage ──────────────────────────────────────────────────────────

function classifyMediaKind(mime: string, name: string): MediaAsset['mediaKind'] {
  const lower = name.toLowerCase();
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    /\.(md|txt|csv|ts|tsx|js|py|doc|docx)$/i.test(lower)
  ) {
    return 'document';
  }
  return 'other';
}

router.get('/files', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const q = ((req.query.q as string) || '').trim().toLowerCase();
  const folder = req.query.folder as string | undefined;
  let files = db.mediaAssets.filter((f) => f.userId === req.user!.id);
  if (folder && folder !== 'all') files = files.filter((f) => f.folder === folder);
  if (q) files = files.filter((f) => f.fileName.toLowerCase().includes(q));
  res.json({ files });
});

router.post('/files/upload', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    fileName: z.string().min(1).max(240),
    mimeType: z.string().min(1).max(160),
    base64Data: z.string().min(1).max(15_000_000),
    folder: z.string().max(80).optional().default('root'),
    projectId: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid file upload payload (max 10MB).' });
  }

  const cleanBase64 = parsed.data.base64Data.includes(',')
    ? parsed.data.base64Data.split(',')[1]
    : parsed.data.base64Data;
  const buffer = Buffer.from(cleanBase64, 'base64');
  const safeName = parsed.data.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const storageFileName = `${uuidv4()}_${safeName}`;
  const uploadsRoot = path.resolve(UPLOADS_DIR);
  const fullPath = path.resolve(uploadsRoot, storageFileName);
  if (!fullPath.startsWith(uploadsRoot + path.sep)) {
    return res.status(400).json({ error: 'Invalid upload destination.' });
  }
  fs.writeFileSync(fullPath, buffer);

  const cloudStorage = await uploadToSupabaseStorage({
    userId: req.user!.id,
    folder: parsed.data.folder,
    storageFileName,
    mimeType: parsed.data.mimeType,
    buffer,
  });

  const db = getDb();
  const asset: MediaAsset = {
    id: uuidv4(),
    userId: req.user!.id,
    projectId: parsed.data.projectId ?? null,
    fileName: parsed.data.fileName,
    mimeType: parsed.data.mimeType,
    sizeBytes: buffer.length,
    folder: parsed.data.folder,
    mediaKind: classifyMediaKind(parsed.data.mimeType, parsed.data.fileName),
    storageBucket: cloudStorage.storageBucket,
    storagePath: cloudStorage.publicUrl ? cloudStorage.storagePath : storageFileName,
    publicUrl: cloudStorage.publicUrl,
    createdAt: new Date().toISOString(),
  };
  db.mediaAssets.unshift(asset);
  saveDb();
  queueSupabaseUpsert('media_assets', req.user!.id, mapMediaAssetRow(asset));
  recordAuditLog(req.user!.id, 'FILE_UPLOADED', 'media_asset', asset.id, asset.fileName);
  res.status(201).json({ file: asset });
});

router.get('/files/:id/content', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const asset = db.mediaAssets.find(
    (f) => f.id === req.params.id && f.userId === req.user!.id
  );
  if (!asset) return res.status(404).json({ error: 'File not found.' });
  const uploadsRoot = path.resolve(UPLOADS_DIR);
  const fullPath = path.resolve(uploadsRoot, path.basename(asset.storagePath));
  if (!fullPath.startsWith(uploadsRoot + path.sep) || !fs.existsSync(fullPath)) {
    if (asset.publicUrl) {
      return res.redirect(asset.publicUrl);
    }
    return res.status(404).json({ error: 'File content missing.' });
  }
  res.setHeader('Content-Type', asset.mimeType);
  res.setHeader('Content-Disposition', `inline; filename="${asset.fileName.replace(/["\r\n]/g, '_')}"`);
  fs.createReadStream(fullPath).pipe(res);
});

router.delete('/files/:id', async (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.mediaAssets.findIndex(
    (f) => f.id === req.params.id && f.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'File not found.' });
  const [removed] = db.mediaAssets.splice(idx, 1);
  const fullPath = path.resolve(UPLOADS_DIR, path.basename(removed.storagePath));
  if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  await deleteFromSupabaseStorage(req.user!.id, removed.storagePath);
  saveDb();
  queueSupabaseDelete('media_assets', req.user!.id, 'id', removed.id);
  res.json({ ok: true });
});

// ─── Research Workspace ───────────────────────────────────────────────────────

router.get('/research', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({
    sessions: db.researchSessions.filter((r) => r.userId === req.user!.id),
  });
});

router.post('/research', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    query: z.string().min(2).max(1500),
    mode: z.enum(['web', 'deep', 'academic', 'document']).default('web'),
    projectId: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Research query required.' });

  try {
    const result = await runGroundedResearch({
      userId: req.user!.id,
      query: parsed.data.query,
      mode: parsed.data.mode,
    });
    const db = getDb();
    const session = {
      id: uuidv4(),
      userId: req.user!.id,
      projectId: parsed.data.projectId ?? null,
      query: parsed.data.query,
      mode: parsed.data.mode,
      analysisMarkdown: result.analysisMarkdown,
      sources: result.sources,
      citations: result.citations,
      notes: '',
      modelUsed: result.modelUsed,
      createdAt: new Date().toISOString(),
    };
    db.researchSessions.unshift(session);
    saveDb();
    queueSupabaseUpsert('research_sessions', req.user!.id, mapResearchRow(session));
    res.status(201).json({ session });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Research request failed.',
    });
  }
});

router.post('/research/stream', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    query: z.string().min(2).max(1500),
    mode: z.enum(['web', 'deep', 'academic', 'document']).default('web'),
    projectId: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Research query required.' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  const emit = (payload: Record<string, unknown>) => {
    if (!res.writableEnded && !abortController.signal.aborted) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  try {
    emit({ type: 'status', text: 'Searching live Google sources...' });
    const result = await streamGroundedResearch({
      userId: req.user!.id,
      query: parsed.data.query,
      mode: parsed.data.mode,
      signal: abortController.signal,
      onStatus: (text) => emit({ type: 'status', text }),
      onChunk: (text) => emit({ type: 'chunk', text }),
    });

    const db = getDb();
    const session = {
      id: uuidv4(),
      userId: req.user!.id,
      projectId: parsed.data.projectId ?? null,
      query: parsed.data.query,
      mode: parsed.data.mode,
      analysisMarkdown: result.analysisMarkdown,
      sources: result.sources,
      citations: result.citations,
      notes: '',
      modelUsed: result.modelUsed,
      createdAt: new Date().toISOString(),
    };
    db.researchSessions.unshift(session);
    saveDb();
    queueSupabaseUpsert('research_sessions', req.user!.id, mapResearchRow(session));

    emit({ type: 'done', session });
    if (!res.writableEnded) res.end();
  } catch (err) {
    emit({
      type: 'error',
      error: err instanceof Error ? err.message : 'Research request failed.',
    });
    if (!res.writableEnded) res.end();
  }
});

router.patch('/research/:id/notes', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const session = db.researchSessions.find(
    (r) => r.id === req.params.id && r.userId === req.user!.id
  );
  if (!session) return res.status(404).json({ error: 'Research session not found.' });
  session.notes = String(req.body?.notes || '').slice(0, 10000);
  saveDb();
  queueSupabaseUpsert('research_sessions', req.user!.id, mapResearchRow(session));
  res.json({ session });
});

router.delete('/research/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.researchSessions.findIndex(
    (r) => r.id === req.params.id && r.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'Research session not found.' });
  db.researchSessions.splice(idx, 1);
  saveDb();
  queueSupabaseDelete('research_sessions', req.user!.id, 'id', req.params.id);
  res.json({ ok: true });
});

// ─── Creative Studio ──────────────────────────────────────────────────────────

router.get('/creative', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({
    jobs: db.creativeJobs.filter((j) => j.userId === req.user!.id),
  });
});

const creativeRequestSchema = z.object({
  modality: z.enum(['image', 'video', 'audio']),
  subType: z.string().min(1).max(80),
  aspectRatio: z.enum(['1:1', '9:16', '16:9', '3:4', '4:3']).optional().default('1:1'),
  prompt: z.string().min(2).max(4000),
  referenceImages: z
    .array(
      z.object({
        assetId: z.string().optional(),
        fileName: z.string().min(1).max(200),
        mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
        roleLabel: z.string().max(80).optional().default('Reference Image'),
        base64Data: z.string().max(12_000_000).optional(),
      })
    )
    .max(4)
    .optional()
    .default([]),
});

const CREATIVE_PROVIDER_MAP = {
  image: 'Gemini Paid Image Synthesis (gemini-3.1-flash-lite-image)',
  video: 'Gemini Omni Video / External Video Engine',
  audio: 'Gemini TTS / Audio Synthesis Provider',
} as const;

function escapeXml(str: string): string {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = (text || '').replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length > maxChars) {
      if (current) lines.push(current);
      current = w;
      if (lines.length >= maxLines) break;
    } else {
      current = (current + ' ' + w).trim();
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines.slice(0, maxLines);
}

function buildCreativePreviewSvg(params: {
  modality: string;
  subType: string;
  aspectRatio: string;
  prompt: string;
  brief: string;
  modelUsed: string;
}): string {
  const dims: Record<string, { w: number; h: number }> = {
    '9:16': { w: 540, h: 960 },
    '16:9': { w: 960, h: 540 },
    '3:4': { w: 600, h: 800 },
    '4:3': { w: 800, h: 600 },
    '1:1': { w: 720, h: 720 },
  };
  const { w, h } = dims[params.aspectRatio] || dims['1:1'];
  const maxChars = w < 620 ? 38 : 66;
  const promptLines = wrapLines(params.prompt, maxChars, 4);
  const briefClean = params.brief.replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim();
  const briefLines = wrapLines(briefClean, maxChars, 5);

  const promptYStart = Math.round(h * 0.28);
  const briefYStart = promptYStart + promptLines.length * 28 + 64;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#070B14"/>
      <stop offset="55%" stop-color="#0B1328"/>
      <stop offset="100%" stop-color="#111C3A"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#3B82F6"/>
      <stop offset="100%" stop-color="#06B6D4"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect x="28" y="28" width="${w - 56}" height="${h - 56}" rx="20" fill="none" stroke="#1E293B" stroke-width="2"/>
  <rect x="44" y="46" width="160" height="28" rx="6" fill="#172554"/>
  <text x="58" y="64" fill="#93C5FD" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="700">${escapeXml(params.modality.toUpperCase())} · ${escapeXml(params.aspectRatio)}</text>
  <text x="${w - 48}" y="64" text-anchor="end" fill="#64748B" font-family="ui-monospace, monospace" font-size="12">${escapeXml(params.modelUsed)}</text>
  <text x="44" y="106" fill="#F8FAFC" font-family="ui-sans-serif, system-ui, sans-serif" font-size="24" font-weight="700">${escapeXml(params.subType)}</text>
  <rect x="44" y="122" width="120" height="4" rx="2" fill="url(#accent)"/>
  <text x="44" y="${promptYStart - 24}" fill="#60A5FA" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">CREATIVE PROMPT</text>
  ${promptLines.map((line, i) => `<text x="44" y="${promptYStart + i * 28}" fill="#E2E8F0" font-family="ui-sans-serif, system-ui, sans-serif" font-size="19">${escapeXml(line)}</text>`).join('\n  ')}
  <text x="44" y="${briefYStart - 24}" fill="#34D399" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">RAHBAR STUDIO DIRECTION</text>
  ${briefLines.map((line, i) => `<text x="44" y="${briefYStart + i * 24}" fill="#94A3B8" font-family="ui-sans-serif, system-ui, sans-serif" font-size="15">${escapeXml(line)}</text>`).join('\n  ')}
  <text x="44" y="${h - 46}" fill="#475569" font-family="ui-monospace, monospace" font-size="12">RAHBAR AI Creative Studio Blueprint</text>
</svg>`;
}

async function persistCreativeReferences(
  userId: string,
  referenceImages: z.infer<typeof creativeRequestSchema>['referenceImages']
) {
  const db = getDb();
  const uploadsRoot = path.resolve(UPLOADS_DIR);
  const savedRefs: Array<{
    assetId: string;
    fileName: string;
    mimeType: string;
    roleLabel: string;
    storagePath: string;
    url?: string;
    sizeKb: number;
  }> = [];

  for (const ref of referenceImages) {
    if (ref.assetId) {
      const existing = db.mediaAssets.find(
        (a) => a.id === ref.assetId && a.userId === userId
      );
      if (existing) {
        savedRefs.push({
          assetId: existing.id,
          fileName: existing.fileName,
          mimeType: existing.mimeType,
          roleLabel: ref.roleLabel,
          storagePath: existing.storagePath,
          url: existing.publicUrl || undefined,
          sizeKb: Math.max(1, Math.round(existing.sizeBytes / 1024)),
        });
        continue;
      }
    }
    if (ref.base64Data) {
      const cleanBase64 = ref.base64Data.includes(',')
        ? ref.base64Data.split(',')[1]
        : ref.base64Data;
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0 || buffer.length > 8 * 1024 * 1024) {
        throw new Error('Each reference image must be under 8MB.');
      }
      const safeName = ref.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storageFileName = `${uuidv4()}_${safeName}`;
      const fullPath = path.resolve(uploadsRoot, storageFileName);
      if (!fullPath.startsWith(uploadsRoot + path.sep)) {
        throw new Error('Invalid reference upload path.');
      }
      fs.writeFileSync(fullPath, buffer);

      const cloud = await uploadToSupabaseStorage({
        userId,
        folder: 'creative-references',
        storageFileName,
        mimeType: ref.mimeType,
        buffer,
      });

      const asset: MediaAsset = {
        id: uuidv4(),
        userId,
        projectId: null,
        fileName: ref.fileName,
        mimeType: ref.mimeType,
        sizeBytes: buffer.length,
        folder: 'creative-references',
        mediaKind: 'image',
        storageBucket: cloud.storageBucket,
        storagePath: cloud.publicUrl ? cloud.storagePath : storageFileName,
        publicUrl: cloud.publicUrl,
        createdAt: new Date().toISOString(),
      };
      db.mediaAssets.unshift(asset);
      queueSupabaseUpsert('media_assets', userId, mapMediaAssetRow(asset));
      savedRefs.push({
        assetId: asset.id,
        fileName: asset.fileName,
        mimeType: asset.mimeType,
        roleLabel: ref.roleLabel,
        storagePath: storageFileName,
        url: cloud.publicUrl || undefined,
        sizeKb: Math.max(1, Math.round(buffer.length / 1024)),
      });
    }
  }
  return savedRefs;
}

router.post('/creative/stream', async (req: AuthenticatedRequest, res) => {
  const parsed = creativeRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Prompt and valid reference image details are required.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  const emit = (payload: Record<string, unknown>) => {
    if (!res.writableEnded && !abortController.signal.aborted) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  try {
    emit({
      type: 'status',
      stage: 'creating',
      text: parsed.data.referenceImages.length > 0
        ? 'Uploading & preparing reference images...'
        : 'Creating studio specification...',
    });

    const savedRefs = await persistCreativeReferences(req.user!.id, parsed.data.referenceImages);

    emit({
      type: 'status',
      stage: 'analyzing',
      text: savedRefs.length > 0
        ? `Analyzing ${savedRefs.length} reference image(s) for ${parsed.data.aspectRatio} frame...`
        : `Designing ${parsed.data.aspectRatio} creative direction...`,
      referenceImages: savedRefs.map(({ assetId, fileName, mimeType, roleLabel, url, sizeKb }) => ({
        assetId,
        fileName,
        mimeType,
        roleLabel,
        url,
        sizeKb,
      })),
    });

    const { text, modelUsed } = await streamGeminiCreativeSpec({
      userId: req.user!.id,
      modality: parsed.data.modality,
      subType: parsed.data.subType,
      aspectRatio: parsed.data.aspectRatio,
      prompt: parsed.data.prompt,
      referenceParts: savedRefs,
      signal: abortController.signal,
      onStatus: (statusText) => {
        emit({ type: 'status', stage: 'generating', text: statusText });
      },
      onChunk: (chunkText) => {
        emit({ type: 'chunk', text: chunkText });
      },
    });

    if (!text && !abortController.signal.aborted) {
      throw new Error('Model returned an empty response. Please try again.');
    }

    const jobId = uuidv4();
    const previewSvg = buildCreativePreviewSvg({
      modality: parsed.data.modality,
      subType: parsed.data.subType,
      aspectRatio: parsed.data.aspectRatio,
      prompt: parsed.data.prompt,
      brief: text,
      modelUsed,
    });
    const svgBuffer = Buffer.from(previewSvg, 'utf8');
    const previewCloud = await uploadToSupabaseStorage({
      userId: req.user!.id,
      folder: 'creative-outputs',
      storageFileName: `${jobId}.svg`,
      mimeType: 'image/svg+xml',
      buffer: svgBuffer,
    });

    const refKb = savedRefs.reduce((acc, r) => acc + r.sizeKb, 0);
    const totalKb = Math.max(1, Math.round(svgBuffer.length / 1024) + refKb);

    const db = getDb();
    const job = {
      id: jobId,
      userId: req.user!.id,
      modality: parsed.data.modality,
      subType: parsed.data.subType,
      aspectRatio: parsed.data.aspectRatio,
      prompt: parsed.data.prompt,
      generatedBrief: text,
      referenceImages: savedRefs.map(({ assetId, fileName, mimeType, roleLabel, url, sizeKb }) => ({
        assetId,
        fileName,
        mimeType,
        roleLabel,
        url,
        sizeKb,
      })),
      modelUsed,
      status: 'completed' as const,
      providerRequired: CREATIVE_PROVIDER_MAP[parsed.data.modality],
      outputUrl: previewCloud.publicUrl || `/api/workspace/creative/${jobId}/preview`,
      storagePath: previewCloud.publicUrl ? previewCloud.storagePath : null,
      sizeKb: totalKb,
      createdAt: new Date().toISOString(),
    };
    db.creativeJobs.unshift(job);
    saveDb();
    queueSupabaseUpsert('creative_jobs', req.user!.id, mapCreativeJobRow(job));

    emit({ type: 'done', job });
    if (!res.writableEnded) res.end();
  } catch (err) {
    emit({
      type: 'error',
      error: err instanceof Error ? err.message : 'Creative studio generation failed.',
    });
    if (!res.writableEnded) res.end();
  }
});

router.post('/creative', async (req: AuthenticatedRequest, res) => {
  const parsed = creativeRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Prompt and valid reference image details are required.' });
  }

  try {
    const savedRefs = await persistCreativeReferences(req.user!.id, parsed.data.referenceImages);
    const { text, modelUsed } = await generateGeminiCreativeSpec({
      userId: req.user!.id,
      modality: parsed.data.modality,
      subType: parsed.data.subType,
      aspectRatio: parsed.data.aspectRatio,
      prompt: parsed.data.prompt,
      referenceParts: savedRefs,
    });

    const jobId = uuidv4();
    const previewSvg = buildCreativePreviewSvg({
      modality: parsed.data.modality,
      subType: parsed.data.subType,
      aspectRatio: parsed.data.aspectRatio,
      prompt: parsed.data.prompt,
      brief: text,
      modelUsed,
    });
    const svgBuffer = Buffer.from(previewSvg, 'utf8');
    const previewCloud = await uploadToSupabaseStorage({
      userId: req.user!.id,
      folder: 'creative-outputs',
      storageFileName: `${jobId}.svg`,
      mimeType: 'image/svg+xml',
      buffer: svgBuffer,
    });
    const refKb = savedRefs.reduce((acc, r) => acc + r.sizeKb, 0);
    const totalKb = Math.max(1, Math.round(svgBuffer.length / 1024) + refKb);

    const db = getDb();
    const job = {
      id: jobId,
      userId: req.user!.id,
      modality: parsed.data.modality,
      subType: parsed.data.subType,
      aspectRatio: parsed.data.aspectRatio,
      prompt: parsed.data.prompt,
      generatedBrief: text,
      referenceImages: savedRefs.map(({ assetId, fileName, mimeType, roleLabel, url, sizeKb }) => ({
        assetId,
        fileName,
        mimeType,
        roleLabel,
        url,
        sizeKb,
      })),
      modelUsed,
      status: 'completed' as const,
      providerRequired: CREATIVE_PROVIDER_MAP[parsed.data.modality],
      outputUrl: previewCloud.publicUrl || `/api/workspace/creative/${jobId}/preview`,
      storagePath: previewCloud.publicUrl ? previewCloud.storagePath : null,
      sizeKb: totalKb,
      createdAt: new Date().toISOString(),
    };
    db.creativeJobs.unshift(job);
    saveDb();
    queueSupabaseUpsert('creative_jobs', req.user!.id, mapCreativeJobRow(job));
    res.status(201).json({ job });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Creative studio generation failed.',
    });
  }
});

router.get('/creative/:id/preview', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const job = db.creativeJobs.find(
    (j) => j.id === req.params.id && j.userId === req.user!.id
  );
  if (!job) return res.status(404).json({ error: 'Creative job not found.' });
  const svg = buildCreativePreviewSvg({
    modality: job.modality,
    subType: job.subType,
    aspectRatio: job.aspectRatio || '1:1',
    prompt: job.prompt,
    brief: job.generatedBrief,
    modelUsed: job.modelUsed || 'gemini-3.5-flash-lite',
  });
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(svg);
});

router.delete('/creative/:id', async (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.creativeJobs.findIndex(
    (j) => j.id === req.params.id && j.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'Creative job not found.' });
  const [removed] = db.creativeJobs.splice(idx, 1);
  if (removed.storagePath) {
    await deleteFromSupabaseStorage(req.user!.id, removed.storagePath);
  }
  saveDb();
  queueSupabaseDelete('creative_jobs', req.user!.id, 'id', removed.id);
  res.json({ ok: true });
});

// ─── Social Media Manager ─────────────────────────────────────────────────────

router.get('/social', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({
    drafts: db.socialDrafts.filter((d) => d.userId === req.user!.id),
  });
});

router.post('/social/generate', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    platform: z.enum(['youtube', 'instagram', 'facebook', 'whatsapp', 'telegram']),
    accountId: z.string().nullable().optional(),
    topic: z.string().min(2).max(1000),
    scheduledFor: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Topic and platform required.' });

  try {
    const db = getDb();
    const targetAccount = parsed.data.accountId
      ? db.connectedAccounts.find(
          (a) => a.id === parsed.data.accountId && a.userId === req.user!.id
        )
      : db.connectedAccounts.find(
          (a) =>
            a.userId === req.user!.id &&
            a.providerKey === parsed.data.platform &&
            (a.status === 'connected' || a.status === 'linked')
        );

    const { text } = await generateGeminiText({
      userId: req.user!.id,
      systemInstruction: `You are the RAHBAR Social Media Strategist. Produce a ready-to-review draft for ${parsed.data.platform}${
        targetAccount?.accountLabel ? ` (Account: ${targetAccount.accountLabel})` : ''
      }. Return JSON with keys: title, caption, hashtags (array of strings without # prefix).`,
      prompt: `Topic: ${parsed.data.topic}`,
      operation: 'social_draft_generation',
    });

    let title = `${parsed.data.platform} Draft`;
    let caption = text;
    let hashtags: string[] = [];
    try {
      const cleaned = text.replace(/```json|```/g, '').trim();
      const obj = JSON.parse(cleaned);
      if (obj.title) title = String(obj.title);
      if (obj.caption) caption = String(obj.caption);
      if (Array.isArray(obj.hashtags)) hashtags = obj.hashtags.map(String);
    } catch {
      // fallback to raw text caption
    }

    const draft = {
      id: uuidv4(),
      userId: req.user!.id,
      platform: parsed.data.platform,
      accountId: targetAccount?.id ?? null,
      accountLabel: targetAccount?.accountLabel || targetAccount?.handle || null,
      title,
      caption,
      hashtags,
      scheduledFor: parsed.data.scheduledFor ?? null,
      status: 'awaiting_approval' as const,
      createdAt: new Date().toISOString(),
    };
    db.socialDrafts.unshift(draft);
    saveDb();
    queueSupabaseUpsert('social_drafts', req.user!.id, mapSocialDraftRow(draft));
    res.status(201).json({ draft });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to generate social draft.',
    });
  }
});

router.post('/social/:id/publish', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const draft = db.socialDrafts.find(
    (d) => d.id === req.params.id && d.userId === req.user!.id
  );
  if (!draft) return res.status(404).json({ error: 'Draft not found.' });

  const account = draft.accountId
    ? db.connectedAccounts.find(
        (a) => a.id === draft.accountId && a.userId === req.user!.id
      )
    : db.connectedAccounts.find(
        (a) =>
          a.userId === req.user!.id &&
          a.providerKey === draft.platform &&
          a.status === 'connected'
      );

  if (!account || account.status !== 'connected') {
    draft.status = 'not_connected_blocked';
    saveDb();
    queueSupabaseUpsert('social_drafts', req.user!.id, mapSocialDraftRow(draft));
    return res.status(422).json({
      error: `API Token Required: ${
        account?.accountLabel || draft.platform
      } is currently ${
        account?.status === 'linked' ? 'profile-linked only' : 'not connected'
      }. Add an OAuth/API token in Connected Apps to publish externally.`,
      draft,
    });
  }
  draft.status = 'approved';
  saveDb();
  queueSupabaseUpsert('social_drafts', req.user!.id, mapSocialDraftRow(draft));
  res.json({ draft });
});

router.delete('/social/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.socialDrafts.findIndex(
    (d) => d.id === req.params.id && d.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'Draft not found.' });
  db.socialDrafts.splice(idx, 1);
  saveDb();
  queueSupabaseDelete('social_drafts', req.user!.id, 'id', req.params.id);
  res.json({ ok: true });
});

// ─── Communication Center ─────────────────────────────────────────────────────

router.get('/communication', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({
    contacts: db.verifiedContacts.filter((c) => c.userId === req.user!.id),
    drafts: db.communicationDrafts.filter((d) => d.userId === req.user!.id),
  });
});

router.post('/communication/contacts', (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    name: z.string().min(1).max(120),
    channel: z.enum(['email', 'whatsapp', 'telegram']),
    handle: z.string().min(2).max(200),
    isVerified: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid contact payload.' });

  const db = getDb();
  const contact = {
    id: uuidv4(),
    userId: req.user!.id,
    ...parsed.data,
    createdAt: new Date().toISOString(),
  };
  db.verifiedContacts.unshift(contact);
  saveDb();
  queueSupabaseUpsert('verified_contacts', req.user!.id, mapContactRow(contact));
  res.status(201).json({ contact });
});

router.delete('/communication/contacts/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.verifiedContacts.findIndex(
    (c) => c.id === req.params.id && c.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'Contact not found.' });
  db.verifiedContacts.splice(idx, 1);
  saveDb();
  queueSupabaseDelete('verified_contacts', req.user!.id, 'id', req.params.id);
  res.json({ ok: true });
});

router.post('/communication/drafts', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    contactId: z.string().min(1),
    subject: z.string().max(240).optional().default(''),
    promptOrBody: z.string().min(2).max(4000),
    generateWithAi: z.boolean().default(false),
    scheduledFor: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid draft payload.' });

  const db = getDb();
  const contact = db.verifiedContacts.find(
    (c) => c.id === parsed.data.contactId && c.userId === req.user!.id
  );
  if (!contact || !contact.isVerified) {
    return res.status(403).json({
      error: 'Security Policy: Messages can only be drafted for verified contacts.',
    });
  }

  let body = parsed.data.promptOrBody;
  if (parsed.data.generateWithAi) {
    try {
      const aiRes = await generateGeminiText({
        userId: req.user!.id,
        systemInstruction: `Draft a crisp, professional ${contact.channel} message to ${contact.name} (${contact.handle}). Output only the message body.`,
        prompt: parsed.data.promptOrBody,
        operation: 'communication_draft',
      });
      body = aiRes.text;
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate communication draft.',
      });
    }
  }

  const draft = {
    id: uuidv4(),
    userId: req.user!.id,
    contactId: contact.id,
    recipientName: contact.name,
    recipientHandle: contact.handle,
    channel: contact.channel,
    subject: parsed.data.subject || `Message to ${contact.name}`,
    body,
    scheduledFor: parsed.data.scheduledFor ?? null,
    status: 'awaiting_approval' as const,
    createdAt: new Date().toISOString(),
  };
  db.communicationDrafts.unshift(draft);
  saveDb();
  queueSupabaseUpsert('communication_drafts', req.user!.id, mapCommDraftRow(draft));
  res.status(201).json({ draft });
});

router.post('/communication/drafts/:id/send', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const draft = db.communicationDrafts.find(
    (d) => d.id === req.params.id && d.userId === req.user!.id
  );
  if (!draft) return res.status(404).json({ error: 'Draft not found.' });

  const providerKey = draft.channel === 'email' ? 'gmail' : draft.channel;
  const account = db.connectedAccounts.find(
    (a) => a.userId === req.user!.id && a.providerKey === providerKey
  );
  if (!account || account.status !== 'connected') {
    draft.status = 'not_connected_blocked';
    saveDb();
    queueSupabaseUpsert('communication_drafts', req.user!.id, mapCommDraftRow(draft));
    return res.status(422).json({
      error: `Not Connected: Official ${draft.channel} API credentials are not configured. Message was not sent.`,
      draft,
    });
  }
  draft.status = 'approved';
  saveDb();
  queueSupabaseUpsert('communication_drafts', req.user!.id, mapCommDraftRow(draft));
  res.json({ draft });
});

router.delete('/communication/drafts/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.communicationDrafts.findIndex(
    (d) => d.id === req.params.id && d.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'Draft not found.' });
  db.communicationDrafts.splice(idx, 1);
  saveDb();
  queueSupabaseDelete('communication_drafts', req.user!.id, 'id', req.params.id);
  res.json({ ok: true });
});

// ─── Memory, Notifications, Connected Apps, Analytics & Audit ────────────────

router.get('/memory', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ memories: db.memories.filter((m) => m.userId === req.user!.id) });
});

router.post('/memory', (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    category: z.enum(['preference', 'fact', 'workflow', 'context']).default('fact'),
    content: z.string().min(2).max(1000),
    projectId: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Memory content required.' });

  const db = getDb();
  const item = {
    id: uuidv4(),
    userId: req.user!.id,
    projectId: parsed.data.projectId ?? null,
    category: parsed.data.category,
    content: parsed.data.content,
    source: 'user',
    createdAt: new Date().toISOString(),
  };
  db.memories.unshift(item);
  saveDb();
  queueSupabaseUpsert('memories', req.user!.id, mapMemoryRow(item));
  res.status(201).json({ memory: item });
});

router.delete('/memory/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.memories.findIndex(
    (m) => m.id === req.params.id && m.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'Memory item not found.' });
  db.memories.splice(idx, 1);
  saveDb();
  queueSupabaseDelete('memories', req.user!.id, 'id', req.params.id);
  res.json({ ok: true });
});

router.get('/notifications', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({
    notifications: db.notifications.filter((n) => n.userId === req.user!.id),
  });
});

router.post('/notifications/read-all', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const updated = [];
  for (const n of db.notifications) {
    if (n.userId === req.user!.id) {
      n.isRead = true;
      updated.push(mapNotificationRow(n));
    }
  }
  saveDb();
  if (updated.length > 0) {
    queueSupabaseUpsert('notifications', req.user!.id, updated);
  }
  res.json({ ok: true });
});

const PROVIDER_METADATA: Record<
  string,
  {
    providerName: string;
    category: 'social' | 'communication' | 'productivity';
    scopes: string[];
  }
> = {
  youtube: {
    providerName: 'YouTube Channel',
    category: 'social',
    scopes: ['youtube.readonly', 'youtube.upload'],
  },
  instagram: {
    providerName: 'Instagram Account',
    category: 'social',
    scopes: ['instagram_basic', 'instagram_content_publish'],
  },
  facebook: {
    providerName: 'Facebook Page',
    category: 'social',
    scopes: ['pages_manage_posts', 'pages_read_engagement'],
  },
  whatsapp: {
    providerName: 'WhatsApp Business',
    category: 'communication',
    scopes: ['whatsapp_business_messaging'],
  },
  telegram: {
    providerName: 'Telegram Bot / Channel',
    category: 'communication',
    scopes: ['bot.sendMessage'],
  },
  gmail: {
    providerName: 'Gmail / Google Account',
    category: 'communication',
    scopes: ['gmail.compose', 'gmail.send'],
  },
  x: {
    providerName: 'X (Twitter)',
    category: 'social',
    scopes: ['tweet.read', 'tweet.write'],
  },
  linkedin: {
    providerName: 'LinkedIn',
    category: 'social',
    scopes: ['r_liteprofile', 'w_member_social'],
  },
  tiktok: {
    providerName: 'TikTok',
    category: 'social',
    scopes: ['user.info.basic', 'video.upload'],
  },
  threads: {
    providerName: 'Threads',
    category: 'social',
    scopes: ['threads_basic', 'threads_content_publish'],
  },
  discord: {
    providerName: 'Discord',
    category: 'communication',
    scopes: ['identify', 'webhook.incoming'],
  },
  github: {
    providerName: 'GitHub',
    category: 'productivity',
    scopes: ['read:user', 'repo'],
  },
};

router.get('/connected-apps', async (req: AuthenticatedRequest, res) => {
  const supabaseCheck = await verifySupabaseConnection();
  syncConnectedAccountsForUser(req.user!.id, supabaseCheck);
  const db = getDb();
  res.json({
    accounts: db.connectedAccounts.filter((a) => a.userId === req.user!.id),
  });
});

router.post('/connected-apps', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    providerKey: z.string().min(1).max(40),
    customProviderName: z.string().max(80).optional(),
    category: z
      .enum(['social', 'communication', 'productivity'])
      .optional(),
    accountLabel: z.string().min(1).max(120),
    handle: z.string().max(120).optional().default(''),
    profileUrl: z.string().max(400).optional().default(''),
    accessToken: z.string().max(2000).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Account name and platform are required.' });
  }

  const key = parsed.data.providerKey.trim().toLowerCase();
  if (key === 'gemini' || key === 'supabase') {
    return res.status(400).json({ error: 'System providers are configured via server secrets.' });
  }

  let normalized;
  try {
    normalized = normalizeAccountUrl(key, parsed.data.handle, parsed.data.profileUrl);
  } catch (err) {
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid profile URL.',
    });
  }

  const meta = PROVIDER_METADATA[key] || {
    providerName: parsed.data.customProviderName?.trim() || key.toUpperCase(),
    category: parsed.data.category || ('social' as const),
    scopes: ['profile.link'],
  };

  const now = new Date().toISOString();
  const accountId = uuidv4();
  let status: 'connected' | 'linked' = 'linked';
  let accountLabel = parsed.data.accountLabel.trim();
  let handle = normalized.handle;
  let profileUrl = normalized.profileUrl;
  let connectionMethod: 'api_token' | 'profile_link' = 'profile_link';
  let hasCredentials = false;
  let details = profileUrl
    ? `Profile linked (${profileUrl}). Add an API/OAuth token to enable automated publishing.`
    : `Account linked (${accountLabel}). Add an API/OAuth token to enable automated publishing.`;

  const token = parsed.data.accessToken.trim();
  if (token) {
    const verify = await verifyProviderToken(key, token);
    if (!verify.verified) {
      return res.status(422).json({
        error: verify.error || verify.details,
      });
    }
    status = 'connected';
    connectionMethod = 'api_token';
    hasCredentials = true;
    accountLabel = verify.accountLabel || accountLabel;
    handle = verify.handle || handle;
    profileUrl = verify.profileUrl || profileUrl;
    details = verify.details;
    setAccountSecret(req.user!.id, accountId, key, token);
  } else if (key === 'youtube' && profileUrl) {
    const ytMeta = await verifyPublicYouTubeChannel(profileUrl);
    if (ytMeta?.title) {
      accountLabel = parsed.data.accountLabel.trim() || ytMeta.title;
      details = `YouTube channel "${ytMeta.title}" linked (${profileUrl}). Add an OAuth access token to upload or publish directly.`;
    }
  }

  const db = getDb();
  // Remove the empty baseline placeholder for this provider when adding a real account
  db.connectedAccounts = db.connectedAccounts.filter(
    (a) =>
      !(
        a.userId === req.user!.id &&
        a.providerKey === key &&
        a.status === 'not_connected' &&
        !a.accountLabel &&
        !a.handle
      )
  );

  const hasExistingForProvider = db.connectedAccounts.some(
    (a) => a.userId === req.user!.id && a.providerKey === key
  );

  const account = {
    id: accountId,
    userId: req.user!.id,
    providerKey: key,
    providerName:
      key === 'custom' && parsed.data.customProviderName?.trim()
        ? parsed.data.customProviderName.trim()
        : meta.providerName,
    category: parsed.data.category || meta.category,
    status,
    accountLabel,
    handle,
    profileUrl,
    connectionMethod,
    hasCredentials,
    isCustom: true,
    isPrimary: !hasExistingForProvider,
    scopes: meta.scopes,
    details,
    lastVerifiedAt: now,
  };

  db.connectedAccounts.push(account);
  saveDb();
  queueSupabaseUpsert('connected_accounts', req.user!.id, mapConnectedAccountRow(account));
  recordAuditLog(
    req.user!.id,
    'ACCOUNT_ADDED',
    'connected_account',
    account.id,
    `${account.providerName}: ${account.accountLabel}`
  );
  res.status(201).json({ account });
});

router.post('/connected-apps/:id/connect-token', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    accessToken: z.string().min(1).max(2000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Access token is required.' });
  }

  const db = getDb();
  const account = db.connectedAccounts.find(
    (a) => a.id === req.params.id && a.userId === req.user!.id
  );
  if (!account) return res.status(404).json({ error: 'Account not found.' });
  if (account.providerKey === 'gemini' || account.providerKey === 'supabase') {
    return res.status(400).json({ error: 'System providers are configured via server secrets.' });
  }

  const verify = await verifyProviderToken(account.providerKey, parsed.data.accessToken);
  if (!verify.verified) {
    return res.status(422).json({ error: verify.error || verify.details });
  }

  setAccountSecret(req.user!.id, account.id, account.providerKey, parsed.data.accessToken.trim());
  account.status = 'connected';
  account.connectionMethod = 'api_token';
  account.hasCredentials = true;
  if (verify.accountLabel) account.accountLabel = verify.accountLabel;
  if (verify.handle) account.handle = verify.handle;
  if (verify.profileUrl) account.profileUrl = verify.profileUrl;
  account.details = verify.details;
  account.lastVerifiedAt = new Date().toISOString();
  saveDb();
  queueSupabaseUpsert('connected_accounts', req.user!.id, mapConnectedAccountRow(account));

  recordAuditLog(
    req.user!.id,
    'ACCOUNT_TOKEN_CONNECTED',
    'connected_account',
    account.id,
    `${account.providerName} verified`
  );
  res.json({ account });
});

router.post('/connected-apps/:id/verify', async (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const account = db.connectedAccounts.find(
    (a) => a.id === req.params.id && a.userId === req.user!.id
  );
  if (!account) return res.status(404).json({ error: 'Account not found.' });

  if (account.providerKey === 'supabase') {
    const check = await verifySupabaseConnection();
    syncConnectedAccountsForUser(req.user!.id, check);
    const updated = db.connectedAccounts.find((a) => a.id === account.id);
    return res.json({ account: updated });
  }

  const token = getAccountSecret(req.user!.id, account.id);
  if (token) {
    const verify = await verifyProviderToken(account.providerKey, token);
    account.status = verify.verified ? 'connected' : 'error';
    account.details = verify.details;
    account.lastVerifiedAt = new Date().toISOString();
    saveDb();
    queueSupabaseUpsert('connected_accounts', req.user!.id, mapConnectedAccountRow(account));
    return res.json({ account });
  }

  if (account.providerKey === 'youtube' && account.profileUrl) {
    const ytMeta = await verifyPublicYouTubeChannel(account.profileUrl);
    if (ytMeta?.title) {
      account.details = `YouTube channel "${ytMeta.title}" verified (${account.profileUrl}). Add an OAuth token for direct uploads.`;
      account.lastVerifiedAt = new Date().toISOString();
      saveDb();
      queueSupabaseUpsert('connected_accounts', req.user!.id, mapConnectedAccountRow(account));
    }
  }
  res.json({ account });
});

router.patch('/connected-apps/:id', (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    accountLabel: z.string().min(1).max(120).optional(),
    handle: z.string().max(120).optional(),
    profileUrl: z.string().max(400).optional(),
    isPrimary: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid account update.' });

  const db = getDb();
  const account = db.connectedAccounts.find(
    (a) => a.id === req.params.id && a.userId === req.user!.id
  );
  if (!account) return res.status(404).json({ error: 'Account not found.' });

  if (parsed.data.handle !== undefined || parsed.data.profileUrl !== undefined) {
    try {
      const normalized = normalizeAccountUrl(
        account.providerKey,
        parsed.data.handle ?? account.handle,
        parsed.data.profileUrl ?? account.profileUrl
      );
      account.handle = normalized.handle;
      account.profileUrl = normalized.profileUrl;
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid profile URL.',
      });
    }
  }
  if (parsed.data.accountLabel !== undefined) {
    account.accountLabel = parsed.data.accountLabel.trim();
  }
  if (parsed.data.isPrimary) {
    for (const a of db.connectedAccounts) {
      if (a.userId === req.user!.id && a.providerKey === account.providerKey) {
        a.isPrimary = a.id === account.id;
      }
    }
  }
  saveDb();
  queueSupabaseUpsert('connected_accounts', req.user!.id, mapConnectedAccountRow(account));
  res.json({ account });
});

router.delete('/connected-apps/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.connectedAccounts.findIndex(
    (a) => a.id === req.params.id && a.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'Account not found.' });
  const target = db.connectedAccounts[idx];
  if (target.providerKey === 'gemini' || target.providerKey === 'supabase') {
    return res.status(400).json({ error: 'Core system providers cannot be removed.' });
  }
  deleteAccountSecret(req.user!.id, target.id);
  db.connectedAccounts.splice(idx, 1);
  syncConnectedAccountsForUser(req.user!.id);
  queueSupabaseDelete('connected_accounts', req.user!.id, 'id', target.id);
  recordAuditLog(
    req.user!.id,
    'ACCOUNT_REMOVED',
    'connected_account',
    target.id,
    `${target.providerName} (${target.accountLabel || 'slot'})`
  );
  res.json({ ok: true });
});

router.get('/analytics', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const usage = db.apiUsage.filter((u) => u.userId === req.user!.id);
  const auditLogs = db.auditLogs.filter((l) => l.userId === req.user!.id).slice(0, 100);
  res.json({ usage, auditLogs });
});

router.get('/supabase/status', async (_req: AuthenticatedRequest, res) => {
  const status = await checkSupabaseSyncHealth();
  res.json({ status });
});

router.get('/supabase/sql', (_req: AuthenticatedRequest, res) => {
  res.json({ sql: getSupabaseSetupSql() });
});

router.post('/supabase/sync', async (req: AuthenticatedRequest, res) => {
  await syncFullUserWorkspace(req.user!.id);
  const status = await checkSupabaseSyncHealth();
  res.json({ status, syncedAt: new Date().toISOString() });
});

router.get('/data/export', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const uid = req.user!.id;
  const exportBundle = {
    exportedAt: new Date().toISOString(),
    profile: db.profiles.find((p) => p.id === uid),
    preferences: db.preferences.find((p) => p.userId === uid),
    projects: db.projects.filter((p) => p.userId === uid),
    conversations: db.conversations.filter((c) => c.userId === uid),
    messages: db.messages.filter((m) => m.userId === uid),
    tasks: db.tasks.filter((t) => t.userId === uid),
    scheduledTasks: db.scheduledTasks.filter((s) => s.userId === uid),
    memories: db.memories.filter((m) => m.userId === uid),
    researchSessions: db.researchSessions.filter((r) => r.userId === uid),
    creativeJobs: db.creativeJobs.filter((j) => j.userId === uid),
    socialDrafts: db.socialDrafts.filter((s) => s.userId === uid),
    verifiedContacts: db.verifiedContacts.filter((c) => c.userId === uid),
    communicationDrafts: db.communicationDrafts.filter((d) => d.userId === uid),
    apiUsage: db.apiUsage.filter((u) => u.userId === uid),
  };
  res.json(exportBundle);
});

export default router;
