import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { ChatAttachment } from '../../src/types/rahbar.ts';
import {
  buildCompactRollingSummary,
  buildPartsFromAttachments,
  shouldUseGoogleSearch,
  streamGeminiChat,
} from '../services/ai/geminiAdapter.ts';
import {
  ConfigurationRequiredError,
  getConfiguredModels,
  resolveConfiguredModel,
} from '../services/ai/modelRouter.ts';
import { AuthenticatedRequest, requireAuth } from '../services/auth.ts';
import { getDb, saveDb } from '../services/database.ts';
import {
  mapConversationRow,
  mapMessageRow,
  queueSupabaseDelete,
  queueSupabaseUpsert,
} from '../services/supabaseSync.ts';

const router = express.Router();
router.use(requireAuth);

const createConversationSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  projectId: z.string().nullable().optional(),
  modelId: z.string().optional(),
  memoryEnabled: z.boolean().optional(),
});

const updateConversationSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  projectId: z.string().nullable().optional(),
  modelId: z.string().optional(),
  memoryEnabled: z.boolean().optional(),
});

const streamChatSchema = z.object({
  conversationId: z.string().min(1),
  message: z.string().min(1).max(24000),
  modelId: z.string().optional(),
  webSearchMode: z.enum(['auto', 'always', 'off']).optional().default('auto'),
  regenerateFromMessageId: z.string().optional(),
  skipSaveUserMessage: z.boolean().optional().default(false),
  attachmentIds: z.array(z.string()).optional().default([]),
});

router.get('/models', (_req, res) => {
  res.json({ models: getConfiguredModels() });
});

router.get('/conversations', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const projectId = req.query.projectId as string | undefined;
  const search = ((req.query.q as string) || '').trim().toLowerCase();

  let list = db.conversations.filter((c) => c.userId === req.user!.id);
  if (projectId) {
    list = list.filter((c) => c.projectId === projectId);
  }
  if (search) {
    list = list.filter((c) => c.title.toLowerCase().includes(search));
  }
  list.sort(
    (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()
  );
  res.json({ conversations: list });
});

router.post('/conversations', (req: AuthenticatedRequest, res) => {
  const parsed = createConversationSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid conversation payload.' });
  }
  const db = getDb();
  const now = new Date().toISOString();
  const prefs = db.preferences.find((p) => p.userId === req.user!.id);
  const conv = {
    id: uuidv4(),
    userId: req.user!.id,
    projectId: parsed.data.projectId ?? null,
    title: parsed.data.title || 'New Conversation',
    modelId: parsed.data.modelId || prefs?.defaultModel || 'gemini-3.5-flash-lite',
    memoryEnabled: parsed.data.memoryEnabled ?? prefs?.memoryEnabled ?? true,
    rollingSummary: '',
    lastMessageAt: now,
    createdAt: now,
    updatedAt: now,
  };
  db.conversations.unshift(conv);
  saveDb();
  queueSupabaseUpsert('conversations', req.user!.id, mapConversationRow(conv));
  res.status(201).json({ conversation: conv });
});

router.get('/conversations/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const conv = db.conversations.find(
    (c) => c.id === req.params.id && c.userId === req.user!.id
  );
  if (!conv) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  const messages = db.messages
    .filter((m) => m.conversationId === conv.id && m.userId === req.user!.id)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  res.json({ conversation: conv, messages });
});

router.patch('/conversations/:id', (req: AuthenticatedRequest, res) => {
  const parsed = updateConversationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid update payload.' });
  }
  const db = getDb();
  const conv = db.conversations.find(
    (c) => c.id === req.params.id && c.userId === req.user!.id
  );
  if (!conv) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  Object.assign(conv, parsed.data, { updatedAt: new Date().toISOString() });
  saveDb();
  queueSupabaseUpsert('conversations', req.user!.id, mapConversationRow(conv));
  res.json({ conversation: conv });
});

router.delete('/conversations/:id', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.conversations.findIndex(
    (c) => c.id === req.params.id && c.userId === req.user!.id
  );
  if (idx === -1) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  db.conversations.splice(idx, 1);
  db.messages = db.messages.filter((m) => m.conversationId !== req.params.id);
  saveDb();
  queueSupabaseDelete('messages', req.user!.id, 'conversation_id', req.params.id);
  queueSupabaseDelete('conversations', req.user!.id, 'id', req.params.id);
  res.json({ ok: true });
});

router.delete('/conversations/:id/messages/:messageId', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const idx = db.messages.findIndex(
    (m) =>
      m.id === req.params.messageId &&
      m.conversationId === req.params.id &&
      m.userId === req.user!.id
  );
  if (idx === -1) {
    return res.status(404).json({ error: 'Message not found.' });
  }
  db.messages.splice(idx, 1);
  saveDb();
  queueSupabaseDelete('messages', req.user!.id, 'id', req.params.messageId);
  res.json({ ok: true });
});

router.post('/stream', async (req: AuthenticatedRequest, res) => {
  const parsed = streamChatSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid chat request.' });
  }

  const db = getDb();
  const conv = db.conversations.find(
    (c) => c.id === parsed.data.conversationId && c.userId === req.user!.id
  );
  if (!conv) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }

  let selectedModel;
  try {
    selectedModel = resolveConfiguredModel(parsed.data.modelId || conv.modelId);
  } catch (err) {
    if (err instanceof ConfigurationRequiredError) {
      return res.status(422).json({ error: err.message });
    }
    return res.status(500).json({ error: 'Model routing failed.' });
  }

  // Handle regenerate mode: remove target assistant message if regenerating
  if (parsed.data.regenerateFromMessageId) {
    db.messages = db.messages.filter(
      (m) =>
        !(
          m.id === parsed.data.regenerateFromMessageId &&
          m.conversationId === conv.id &&
          m.userId === req.user!.id &&
          m.role === 'assistant'
        )
    );
    queueSupabaseDelete('messages', req.user!.id, 'id', parsed.data.regenerateFromMessageId);
  }

  // Build attachments from uploaded media assets (compact URLs, no bloated binary)
  const attachedAssets = db.mediaAssets.filter(
    (a) => a.userId === req.user!.id && parsed.data.attachmentIds.includes(a.id)
  );
  const chatAttachments: ChatAttachment[] = attachedAssets.map((a) => ({
    id: uuidv4(),
    fileName: a.fileName,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    fileAssetId: a.id,
    url: a.publicUrl || undefined,
  }));

  // Save user message (unless regenerating or retrying an already-saved turn)
  if (!parsed.data.regenerateFromMessageId && !parsed.data.skipSaveUserMessage) {
    const userMsg = {
      id: uuidv4(),
      conversationId: conv.id,
      userId: req.user!.id,
      role: 'user' as const,
      content: parsed.data.message,
      attachments: chatAttachments,
      tokensUsed: 0,
      latencyMs: 0,
      createdAt: new Date().toISOString(),
    };
    db.messages.push(userMsg);

    if (conv.title === 'New Conversation') {
      conv.title = parsed.data.message.slice(0, 64).trim() || 'New Conversation';
    }
    conv.lastMessageAt = userMsg.createdAt;
    conv.updatedAt = userMsg.createdAt;
    saveDb();
    queueSupabaseUpsert('conversations', req.user!.id, mapConversationRow(conv));
    queueSupabaseUpsert('messages', req.user!.id, mapMessageRow(userMsg));
  }

  // Gather prior conversation turns + compact rolling summary for unlimited multi-day chat
  const allConvMsgs = db.messages
    .filter((m) => m.conversationId === conv.id && m.userId === req.user!.id)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const historyMsgs = allConvMsgs.slice(0, -1);
  if (historyMsgs.length > 12) {
    const older = historyMsgs.slice(0, -12);
    conv.rollingSummary = buildCompactRollingSummary(conv.rollingSummary, older);
  }

  const history = historyMsgs.slice(-12).map((m) => ({
    role: (m.role === 'assistant' ? 'model' : 'user') as 'user' | 'model',
    parts: [{ text: m.content.slice(0, 3500) }],
  }));

  const project = conv.projectId
    ? db.projects.find((p) => p.id === conv.projectId && p.userId === req.user!.id)
    : null;
  const userMemories = conv.memoryEnabled
    ? db.memories
        .filter((m) => m.userId === req.user!.id)
        .slice(0, 6)
        .map((m) => `- [${m.category}] ${m.content}`)
    : [];

  const systemInstruction = [
    `You are RAHBAR AI, a fast, helpful Personal AI assistant for ${req.user!.fullName}.`,
    `Give direct, clear, natural answers right away. Match the user's language (English, Hindi, Hinglish, Urdu, etc.). Never fabricate tool actions.`,
    project ? `Project (${project.name}): ${project.description} ${project.systemContext}` : '',
    conv.rollingSummary ? `Earlier Conversation Context:\n${conv.rollingSummary}` : '',
    userMemories.length > 0 ? `Memory:\n${userMemories.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const userParts = buildPartsFromAttachments(
    parsed.data.message,
    attachedAssets.map((a) => ({
      fileName: a.fileName,
      mimeType: a.mimeType,
      storagePath: a.storagePath,
    }))
  );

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

  try {
    const assistantMsgId = uuidv4();
    res.write(
      `data: ${JSON.stringify({
        type: 'meta',
        messageId: assistantMsgId,
        modelId: selectedModel.id,
        conversationTitle: conv.title,
      })}\n\n`
    );

    const useGoogleSearch =
      parsed.data.webSearchMode === 'always'
        ? true
        : parsed.data.webSearchMode === 'off'
        ? false
        : shouldUseGoogleSearch(parsed.data.message);

    const { fullText, modelUsed, sources, inputTokens, outputTokens, latencyMs } =
      await streamGeminiChat({
        userId: req.user!.id,
        modelId: selectedModel.id,
        systemInstruction,
        history,
        userParts,
        useGoogleSearch,
        signal: abortController.signal,
        onStatus: (statusText) => {
          if (!res.writableEnded && !abortController.signal.aborted) {
            res.write(`data: ${JSON.stringify({ type: 'status', text: statusText })}\n\n`);
          }
        },
        onChunk: (textChunk) => {
          if (!res.writableEnded && !abortController.signal.aborted) {
            res.write(`data: ${JSON.stringify({ type: 'chunk', text: textChunk })}\n\n`);
          }
        },
      });

    if (!fullText && !abortController.signal.aborted) {
      throw new Error('Model returned an empty response. Please try again.');
    }

    if (!fullText.trim()) {
      if (!res.writableEnded) res.end();
      return;
    }

    const finalContent = abortController.signal.aborted
      ? `${fullText}\n\n*[Generation stopped]*`
      : fullText;

    const assistantMsg = {
      id: assistantMsgId,
      conversationId: conv.id,
      userId: req.user!.id,
      role: 'assistant' as const,
      content: finalContent,
      modelId: modelUsed || selectedModel.id,
      provider: selectedModel.provider,
      attachments: [],
      sources: sources.slice(0, 5),
      tokensUsed: inputTokens + outputTokens,
      latencyMs,
      createdAt: new Date().toISOString(),
    };
    db.messages.push(assistantMsg);
    conv.lastMessageAt = assistantMsg.createdAt;
    conv.updatedAt = assistantMsg.createdAt;
    saveDb();
    queueSupabaseUpsert('conversations', req.user!.id, mapConversationRow(conv));
    queueSupabaseUpsert('messages', req.user!.id, mapMessageRow(assistantMsg));

    if (!res.writableEnded) {
      res.write(
        `data: ${JSON.stringify({
          type: 'done',
          message: assistantMsg,
        })}\n\n`
      );
      res.end();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Streaming failed.';
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: 'error', error: message })}\n\n`);
      res.end();
    }
  }
});

export default router;
