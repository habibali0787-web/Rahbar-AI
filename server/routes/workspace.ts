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
} from '../services/ai/geminiAdapter.ts';
import { AuthenticatedRequest, requireAuth } from '../services/auth.ts';
import {
  getDb,
  recordAuditLog,
  saveDb,
  syncConnectedAccountsForUser,
  UPLOADS_DIR,
} from '../services/database.ts';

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

router.post('/files/upload', (req: AuthenticatedRequest, res) => {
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
    storagePath: storageFileName,
    createdAt: new Date().toISOString(),
  };
  db.mediaAssets.unshift(asset);
  saveDb();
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
    return res.status(404).json({ error: 'File content missing.' });
  }
  res.setHeader('Content-Type', asset.mimeType);
  res.setHeader('Content-Disposition', `inline; filename="${asset.fileName.replace(/["\r\n]/g, '_')}"`);
  fs.createReadStream(fullPath).pipe(res);
});

router.delete('/files/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.mediaAssets.findIndex(
    (f) => f.id === req.params.id && f.userId === req.user!.id
  );
  if (idx === -1) return res.status(404).json({ error: 'File not found.' });
  const [removed] = db.mediaAssets.splice(idx, 1);
  const fullPath = path.resolve(UPLOADS_DIR, path.basename(removed.storagePath));
  if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  saveDb();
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
    res.status(201).json({ session });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Research request failed.',
    });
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
  res.json({ session });
});

// ─── Creative Studio ──────────────────────────────────────────────────────────

router.get('/creative', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({
    jobs: db.creativeJobs.filter((j) => j.userId === req.user!.id),
  });
});

router.post('/creative', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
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
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Prompt and valid reference image details are required.' });
  }

  const providerMap = {
    image: 'Gemini Paid Image Synthesis (gemini-3.1-flash-lite-image)',
    video: 'Gemini Omni Video / External Video Engine',
    audio: 'Gemini TTS / Audio Synthesis Provider',
  };

  try {
    const db = getDb();
    const uploadsRoot = path.resolve(UPLOADS_DIR);
    const savedRefs: Array<{
      assetId: string;
      fileName: string;
      mimeType: string;
      roleLabel: string;
      storagePath: string;
    }> = [];

    for (const ref of parsed.data.referenceImages) {
      if (ref.assetId) {
        const existing = db.mediaAssets.find(
          (a) => a.id === ref.assetId && a.userId === req.user!.id
        );
        if (existing) {
          savedRefs.push({
            assetId: existing.id,
            fileName: existing.fileName,
            mimeType: existing.mimeType,
            roleLabel: ref.roleLabel,
            storagePath: existing.storagePath,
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
          return res.status(400).json({ error: 'Each reference image must be under 8MB.' });
        }
        const safeName = ref.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
        const storageFileName = `${uuidv4()}_${safeName}`;
        const fullPath = path.resolve(uploadsRoot, storageFileName);
        if (!fullPath.startsWith(uploadsRoot + path.sep)) {
          return res.status(400).json({ error: 'Invalid reference upload path.' });
        }
        fs.writeFileSync(fullPath, buffer);
        const asset: MediaAsset = {
          id: uuidv4(),
          userId: req.user!.id,
          projectId: null,
          fileName: ref.fileName,
          mimeType: ref.mimeType,
          sizeBytes: buffer.length,
          folder: 'creative-references',
          mediaKind: 'image',
          storagePath: storageFileName,
          createdAt: new Date().toISOString(),
        };
        db.mediaAssets.unshift(asset);
        savedRefs.push({
          assetId: asset.id,
          fileName: asset.fileName,
          mimeType: asset.mimeType,
          roleLabel: ref.roleLabel,
          storagePath: asset.storagePath,
        });
      }
    }

    const { text, modelUsed } = await generateGeminiCreativeSpec({
      userId: req.user!.id,
      modality: parsed.data.modality,
      subType: parsed.data.subType,
      aspectRatio: parsed.data.aspectRatio,
      prompt: parsed.data.prompt,
      referenceParts: savedRefs,
    });

    const job = {
      id: uuidv4(),
      userId: req.user!.id,
      modality: parsed.data.modality,
      subType: parsed.data.subType,
      aspectRatio: parsed.data.aspectRatio,
      prompt: parsed.data.prompt,
      generatedBrief: text,
      referenceImages: savedRefs.map(({ assetId, fileName, mimeType, roleLabel }) => ({
        assetId,
        fileName,
        mimeType,
        roleLabel,
      })),
      modelUsed,
      status: 'configuration_required' as const,
      providerRequired: providerMap[parsed.data.modality],
      outputUrl: null,
      createdAt: new Date().toISOString(),
    };
    db.creativeJobs.unshift(job);
    saveDb();
    res.status(201).json({ job });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Creative studio generation failed.',
    });
  }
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
  res.json({ draft });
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
  res.status(201).json({ contact });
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
    return res.status(422).json({
      error: `Not Connected: Official ${draft.channel} API credentials are not configured. Message was not sent.`,
      draft,
    });
  }
  draft.status = 'approved';
  saveDb();
  res.json({ draft });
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
  for (const n of db.notifications) {
    if (n.userId === req.user!.id) n.isRead = true;
  }
  saveDb();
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
    return res.json({ account });
  }

  if (account.providerKey === 'youtube' && account.profileUrl) {
    const ytMeta = await verifyPublicYouTubeChannel(account.profileUrl);
    if (ytMeta?.title) {
      account.details = `YouTube channel "${ytMeta.title}" verified (${account.profileUrl}). Add an OAuth token for direct uploads.`;
      account.lastVerifiedAt = new Date().toISOString();
      saveDb();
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
    apiUsage: db.apiUsage.filter((u) => u.userId === uid),
  };
  res.json(exportBundle);
});

export default router;
