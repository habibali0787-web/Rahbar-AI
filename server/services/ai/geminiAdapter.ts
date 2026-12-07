import { GoogleGenAI, Part, ThinkingLevel, Type } from '@google/genai';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { ResearchSource } from '../../../src/types/rahbar.ts';
import { getEnvConfig } from '../../config/env.ts';
import { getDb, saveDb, UPLOADS_DIR } from '../database.ts';

function createGeminiClient(): GoogleGenAI {
  const { hasGemini, geminiKey } = getEnvConfig();
  if (!hasGemini) {
    throw new Error(
      'Configuration Required: GEMINI_API_KEY is not configured on the server.'
    );
  }
  return new GoogleGenAI({
    apiKey: geminiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isRateLimitOrTransient(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('try again later') ||
    msg.includes('overloaded') ||
    msg.includes('quota')
  );
}

function getFallbackModel(modelId: string): string {
  return modelId === 'gemini-3.1-flash-lite'
    ? 'gemini-4-hydrogen'
    : 'gemini-3.1-flash-lite';
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function formatGeminiError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err || 'AI request failed.');
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return new Error(
      'AI rate limit reached temporarily. Please wait a few seconds and try again.'
    );
  }
  if (raw.includes('503') || raw.toLowerCase().includes('high demand') || raw.includes('UNAVAILABLE')) {
    return new Error(
      'The selected AI model is experiencing temporary high demand. Please retry in a moment.'
    );
  }
  try {
    const parsed = JSON.parse(raw);
    const nestedMsg = parsed?.error?.message || parsed?.message;
    if (typeof nestedMsg === 'string' && nestedMsg.trim()) {
      return new Error(nestedMsg.trim());
    }
  } catch {
    const match = raw.match(/"message"\s*:\s*"([^"]+)"/);
    if (match?.[1]) {
      return new Error(match[1]);
    }
  }
  return err instanceof Error ? err : new Error(raw);
}

function recordUsage(params: {
  userId: string;
  modelId: string;
  operation: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  status: 'success' | 'error';
}) {
  const db = getDb();
  const totalTokens = params.inputTokens + params.outputTokens;
  // Approximate standard flash-tier cost tracking in USD
  const estimatedCostUsd = Number(
    ((params.inputTokens * 0.00000015) + (params.outputTokens * 0.0000006)).toFixed(6)
  );
  db.apiUsage.unshift({
    id: uuidv4(),
    userId: params.userId,
    provider: 'gemini',
    modelId: params.modelId,
    operation: params.operation,
    inputTokens: params.inputTokens,
    outputTokens: params.outputTokens,
    totalTokens,
    estimatedCostUsd,
    latencyMs: params.latencyMs,
    status: params.status,
    createdAt: new Date().toISOString(),
  });
  if (db.apiUsage.length > 1000) {
    db.apiUsage = db.apiUsage.slice(0, 1000);
  }
  saveDb();
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil((text || '').length / 4));
}

export interface AttachmentPartInput {
  fileName: string;
  mimeType: string;
  storagePath?: string;
  inlineTextPreview?: string;
}

export function buildPartsFromAttachments(
  text: string,
  attachments: AttachmentPartInput[] = []
): Part[] {
  const parts: Part[] = [];
  const uploadsRoot = path.resolve(UPLOADS_DIR);
  for (const att of attachments) {
    if (att.storagePath) {
      const fullPath = path.resolve(uploadsRoot, path.basename(att.storagePath));
      if (fullPath.startsWith(uploadsRoot + path.sep) && fs.existsSync(fullPath)) {
        const buffer = fs.readFileSync(fullPath);
        if (
          att.mimeType.startsWith('image/') ||
          att.mimeType === 'application/pdf' ||
          att.mimeType.startsWith('audio/')
        ) {
          parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: buffer.toString('base64'),
            },
          });
          continue;
        }
        // Text/code/json/csv/md files
        const content = buffer.toString('utf8').slice(0, 24000);
        parts.push({
          text: `[Attached File: ${att.fileName} (${att.mimeType})]\n\`\`\`\n${content}\n\`\`\``,
        });
        continue;
      }
    }
    if (att.inlineTextPreview) {
      parts.push({
        text: `[Attached File: ${att.fileName}]\n${att.inlineTextPreview.slice(0, 16000)}`,
      });
    }
  }
  if (text.trim()) {
    parts.push({ text });
  }
  return parts;
}

function pickThinkingLevel(modelId: string, complexityHint?: string): ThinkingLevel {
  if (modelId === 'gemini-3.1-flash-lite') {
    return ThinkingLevel.MINIMAL;
  }
  const text = (complexityHint || '').toLowerCase();
  const isDeepPrompt =
    text.length > 500 ||
    /\b(architect|debug|proof|step-by-step|deep analysis|compare in detail|refactor entire|algorithm)\b/.test(
      text
    );
  return isDeepPrompt ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW;
}

function extractPartText(chunk: {
  text?: string;
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
}): string {
  if (typeof chunk.text === 'string' && chunk.text.length > 0) {
    return chunk.text;
  }
  const parts = chunk.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
}

export async function streamGeminiChat(params: {
  userId: string;
  modelId: string;
  systemInstruction: string;
  history: Array<{ role: 'user' | 'model'; parts: Part[] }>;
  userParts: Part[];
  useGoogleSearch?: boolean;
  signal?: AbortSignal;
  onChunk: (chunkText: string) => void;
}): Promise<{
  fullText: string;
  sources: ResearchSource[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}> {
  const ai = createGeminiClient();
  const startedAt = Date.now();
  const contents = [
    ...params.history,
    { role: 'user' as const, parts: params.userParts },
  ];
  const promptPreview = params.userParts
    .map((p) => ('text' in p && p.text ? p.text : ''))
    .join(' ');

  let fullText = '';
  let inputTokens = estimateTokens(
    params.systemInstruction + JSON.stringify(params.userParts)
  );
  let outputTokens = 0;
  const seenUris = new Set<string>();
  const sources: ResearchSource[] = [];
  const enableSearch = params.useGoogleSearch !== false;

  const executeStream = async (activeModelId: string, withSearch: boolean) => {
    const thinkingLevel = pickThinkingLevel(activeModelId, promptPreview);
    const stream = await ai.models.generateContentStream({
      model: activeModelId,
      contents,
      config: {
        systemInstruction: params.systemInstruction,
        thinkingConfig: { thinkingLevel },
        ...(withSearch ? { tools: [{ googleSearch: {} }] } : {}),
      },
    });

    for await (const chunk of stream) {
      if (params.signal?.aborted) {
        break;
      }
      const chunkText = extractPartText(chunk);
      if (chunkText) {
        fullText += chunkText;
        params.onChunk(chunkText);
      }
      const groundingChunks =
        chunk.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      for (const gc of groundingChunks) {
        const uri = gc.web?.uri;
        const title = gc.web?.title || uri || 'Google Search Source';
        if (uri && !seenUris.has(uri)) {
          seenUris.add(uri);
          sources.push({ title, uri });
        }
      }
      if (chunk.usageMetadata) {
        inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
        outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
      }
    }
  };

  let usedModel = params.modelId;
  try {
    const fallbackModel = getFallbackModel(params.modelId);
    const attempts: Array<{ model: string; search: boolean; delayMs: number }> = enableSearch
      ? [
          { model: params.modelId, search: true, delayMs: 0 },
          { model: params.modelId, search: true, delayMs: 700 },
          { model: fallbackModel, search: true, delayMs: 1400 },
          { model: fallbackModel, search: false, delayMs: 2000 },
          { model: params.modelId, search: false, delayMs: 2600 },
        ]
      : [
          { model: params.modelId, search: false, delayMs: 0 },
          { model: params.modelId, search: false, delayMs: 700 },
          { model: fallbackModel, search: false, delayMs: 1400 },
          { model: params.modelId, search: false, delayMs: 2200 },
        ];

    let lastErr: unknown = null;
    for (let i = 0; i < attempts.length; i++) {
      const attempt = attempts[i];
      if (params.signal?.aborted) break;
      if (attempt.delayMs > 0) {
        await sleep(attempt.delayMs, params.signal);
        if (params.signal?.aborted) break;
      }
      usedModel = attempt.model;
      try {
        await executeStream(attempt.model, attempt.search);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        // Never retry if partial tokens already streamed or user aborted
        if (fullText || params.signal?.aborted) {
          throw err;
        }
        // If error is non-transient and search is off, stop retrying immediately
        if (!isRateLimitOrTransient(err) && !attempt.search) {
          throw err;
        }
      }
    }
    if (lastErr && !fullText && !params.signal?.aborted) {
      throw lastErr;
    }

    if (!outputTokens) {
      outputTokens = estimateTokens(fullText);
    }
    const latencyMs = Date.now() - startedAt;
    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: 'chat_stream',
      inputTokens,
      outputTokens,
      latencyMs,
      status: 'success',
    });

    return { fullText, sources, inputTokens, outputTokens, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: 'chat_stream',
      inputTokens,
      outputTokens: estimateTokens(fullText),
      latencyMs,
      status: 'error',
    });
    throw formatGeminiError(err);
  }
}

export async function generateGeminiText(params: {
  userId: string;
  modelId?: string;
  systemInstruction: string;
  prompt: string;
  operation: string;
  useGoogleSearch?: boolean;
}): Promise<{ text: string; tokensUsed: number; latencyMs: number }> {
  const ai = createGeminiClient();
  const modelId = params.modelId || 'gemini-4-hydrogen';
  const startedAt = Date.now();

  let usedModel = modelId;
  try {
    const callModel = async (targetModel: string, withSearch: boolean) =>
      ai.models.generateContent({
        model: targetModel,
        contents: params.prompt,
        config: {
          systemInstruction: params.systemInstruction,
          thinkingConfig: {
            thinkingLevel:
              targetModel === 'gemini-3.1-flash-lite'
                ? ThinkingLevel.MINIMAL
                : ThinkingLevel.LOW,
          },
          ...(withSearch ? { tools: [{ googleSearch: {} }] } : {}),
        },
      });

    const wantSearch = Boolean(params.useGoogleSearch);
    const fallbackModel = getFallbackModel(modelId);
    const attempts: Array<{ model: string; search: boolean; delayMs: number }> = wantSearch
      ? [
          { model: modelId, search: true, delayMs: 0 },
          { model: modelId, search: true, delayMs: 650 },
          { model: fallbackModel, search: true, delayMs: 1350 },
          { model: fallbackModel, search: false, delayMs: 2000 },
        ]
      : [
          { model: modelId, search: false, delayMs: 0 },
          { model: modelId, search: false, delayMs: 650 },
          { model: fallbackModel, search: false, delayMs: 1350 },
          { model: modelId, search: false, delayMs: 2100 },
        ];

    let response;
    let lastErr: unknown = null;
    for (const attempt of attempts) {
      if (attempt.delayMs > 0) await sleep(attempt.delayMs);
      usedModel = attempt.model;
      try {
        response = await callModel(attempt.model, attempt.search);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (!isRateLimitOrTransient(err) && !attempt.search) {
          throw err;
        }
      }
    }
    if (!response) {
      throw lastErr || new Error('Gemini text generation failed.');
    }

    const text = response.text || '';
    const inputTokens =
      response.usageMetadata?.promptTokenCount ?? estimateTokens(params.prompt);
    const outputTokens =
      response.usageMetadata?.candidatesTokenCount ?? estimateTokens(text);
    const latencyMs = Date.now() - startedAt;

    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: params.operation,
      inputTokens,
      outputTokens,
      latencyMs,
      status: 'success',
    });

    return { text, tokensUsed: inputTokens + outputTokens, latencyMs };
  } catch (err) {
    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: params.operation,
      inputTokens: estimateTokens(params.prompt),
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
    });
    throw formatGeminiError(err);
  }
}

export interface AgentPlanOutput {
  intent: string;
  selectedAgentSlug: string;
  taskTitle: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  requiresApproval: boolean;
  approvalReason: string;
  steps: Array<{
    stepNumber: number;
    title: string;
    toolName: string;
    toolArgsJson: string;
    requiresApproval: boolean;
  }>;
  directReplyGuidance: string;
  directAnswer: string;
}

export async function planWithGemini(params: {
  userId: string;
  instruction: string;
  availableAgents: Array<{ slug: string; name: string; allowedTools: string[] }>;
  availableProjects: Array<{ id: string; name: string }>;
  memories: string[];
}): Promise<{ plan: AgentPlanOutput; tokensUsed: number }> {
  const ai = createGeminiClient();
  const modelId = 'gemini-4-hydrogen';
  const startedAt = Date.now();

  const systemInstruction = `You are the RAHBAR AI Master Agent Planner.
Analyze the user's natural language command and decompose it into a deterministic, verifiable execution plan.
Available specialized agent slugs: ${params.availableAgents.map((a) => `${a.slug} (tools: ${a.allowedTools.join(', ') || 'none'})`).join('; ')}.
Available projects: ${params.availableProjects.map((p) => `${p.name} [id=${p.id}]`).join('; ') || 'none'}.
User memory context: ${params.memories.slice(0, 8).join(' | ') || 'none'}.

Allowlisted tool names ONLY (never invent new tool names, use "none" if purely conversational/analytical):
- "none": no external tool mutation needed, answer analytically
- "create_project": args {"name": string, "description": string}
- "create_task": args {"title": string, "instruction": string, "priority": "low"|"medium"|"high"|"critical"}
- "schedule_automation": args {"title": string, "instruction": string, "scheduleType": "once"|"daily"|"weekly"|"monthly"|"custom", "cronExpression": string}
- "web_research": args {"query": string, "mode": "web"|"deep"|"academic"}
- "save_memory": args {"category": "preference"|"fact"|"workflow"|"context", "content": string}
- "draft_social_post": args {"platform": "youtube"|"instagram"|"facebook"|"whatsapp"|"telegram", "title": string, "caption": string, "hashtags": string[]}
- "draft_communication": args {"channel": "email"|"whatsapp"|"telegram", "recipientName": string, "recipientHandle": string, "subject": string, "body": string}

Mark requiresApproval=true for any external-facing draft, automation schedule creation, or sensitive action.
If all steps use toolName="none" (pure Q&A or explanation without running tools), write the complete, crisp, helpful user-facing answer in "directAnswer" so no second round-trip is needed; otherwise leave "directAnswer" empty string.`;

  let usedModel = modelId;
  try {
    const callPlan = async (targetModel: string) =>
      ai.models.generateContent({
        model: targetModel,
        contents: `Command: ${params.instruction}`,
        config: {
          systemInstruction,
          thinkingConfig: {
            thinkingLevel:
              targetModel === 'gemini-3.1-flash-lite'
                ? ThinkingLevel.MINIMAL
                : ThinkingLevel.LOW,
          },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              intent: { type: Type.STRING },
              selectedAgentSlug: { type: Type.STRING },
              taskTitle: { type: Type.STRING },
              priority: {
                type: Type.STRING,
                enum: ['low', 'medium', 'high', 'critical'],
              },
              requiresApproval: { type: Type.BOOLEAN },
              approvalReason: { type: Type.STRING },
              steps: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    stepNumber: { type: Type.INTEGER },
                    title: { type: Type.STRING },
                    toolName: { type: Type.STRING },
                    toolArgsJson: { type: Type.STRING },
                    requiresApproval: { type: Type.BOOLEAN },
                  },
                  required: ['stepNumber', 'title', 'toolName', 'toolArgsJson', 'requiresApproval'],
                },
              },
              directReplyGuidance: { type: Type.STRING },
              directAnswer: { type: Type.STRING },
            },
            required: [
              'intent',
              'selectedAgentSlug',
              'taskTitle',
              'priority',
              'requiresApproval',
              'approvalReason',
              'steps',
              'directReplyGuidance',
              'directAnswer',
            ],
          },
        },
      });

    const planAttempts: Array<{ model: string; delayMs: number }> = [
      { model: modelId, delayMs: 0 },
      { model: modelId, delayMs: 650 },
      { model: 'gemini-3.1-flash-lite', delayMs: 1350 },
      { model: 'gemini-3.1-flash-lite', delayMs: 2100 },
    ];
    let response;
    let lastErr: unknown = null;
    for (const attempt of planAttempts) {
      if (attempt.delayMs > 0) await sleep(attempt.delayMs);
      usedModel = attempt.model;
      try {
        response = await callPlan(attempt.model);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (!isRateLimitOrTransient(err)) {
          throw err;
        }
      }
    }
    if (!response) {
      throw lastErr || new Error('Agent planning failed.');
    }

    const raw = (response.text || '{}').trim();
    const parsed = JSON.parse(raw) as AgentPlanOutput;
    const inputTokens =
      response.usageMetadata?.promptTokenCount ?? estimateTokens(params.instruction);
    const outputTokens =
      response.usageMetadata?.candidatesTokenCount ?? estimateTokens(raw);

    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: 'agent_planning',
      inputTokens,
      outputTokens,
      latencyMs: Date.now() - startedAt,
      status: 'success',
    });

    return { plan: parsed, tokensUsed: inputTokens + outputTokens };
  } catch (err) {
    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: 'agent_planning',
      inputTokens: estimateTokens(params.instruction),
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
    });
    throw formatGeminiError(err);
  }
}

export async function runGroundedResearch(params: {
  userId: string;
  query: string;
  mode: 'web' | 'deep' | 'academic' | 'document';
}): Promise<{
  analysisMarkdown: string;
  sources: ResearchSource[];
  citations: string[];
  modelUsed: string;
  tokensUsed: number;
}> {
  const ai = createGeminiClient();
  const modelId = 'gemini-4-hydrogen';
  const startedAt = Date.now();

  const systemInstruction = `You are the RAHBAR AI Research Agent operating in ${params.mode} research mode.
CRITICAL RULES:
- Base factual claims strictly on verified retrieved sources.
- Clearly distinguish observed source findings from analytical synthesis.
- Never fabricate URLs, DOI numbers, or academic citations.
- Structure output with Executive Summary, Key Findings, Methodology/Evidence Notes, and Actionable Takeaways.`;

  let usedModel = modelId;
  try {
    const thinkingLevel =
      params.mode === 'deep' || params.mode === 'academic'
        ? ThinkingLevel.MEDIUM
        : ThinkingLevel.LOW;

    const callResearch = async (targetModel: string, withSearch: boolean) =>
      ai.models.generateContent({
        model: targetModel,
        contents: params.query,
        config: {
          systemInstruction: withSearch
            ? systemInstruction
            : `${systemInstruction}\nNote: Live web search quota was temporarily unavailable; synthesize carefully from verified technical knowledge and explicitly state that live web links could not be retrieved in this run.`,
          thinkingConfig: {
            thinkingLevel:
              targetModel === 'gemini-3.1-flash-lite'
                ? ThinkingLevel.MINIMAL
                : thinkingLevel,
          },
          ...(withSearch ? { tools: [{ googleSearch: {} }] } : {}),
        },
      });

    const researchAttempts: Array<{ model: string; search: boolean; delayMs: number }> = [
      { model: modelId, search: true, delayMs: 0 },
      { model: modelId, search: true, delayMs: 700 },
      { model: getFallbackModel(modelId), search: true, delayMs: 1400 },
      { model: getFallbackModel(modelId), search: false, delayMs: 2100 },
    ];
    let response;
    let lastErr: unknown = null;
    for (const attempt of researchAttempts) {
      if (attempt.delayMs > 0) await sleep(attempt.delayMs);
      usedModel = attempt.model;
      try {
        response = await callResearch(attempt.model, attempt.search);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (!isRateLimitOrTransient(err) && !attempt.search) {
          throw err;
        }
      }
    }
    if (!response) {
      throw lastErr || new Error('Grounded research failed.');
    }

    const analysisMarkdown = response.text || 'No research synthesis returned.';
    const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const seenUris = new Set<string>();
    const sources: ResearchSource[] = [];

    for (const chunk of chunks) {
      const uri = chunk.web?.uri;
      const title = chunk.web?.title || uri || 'Verified Web Source';
      if (uri && !seenUris.has(uri)) {
        seenUris.add(uri);
        sources.push({ title, uri });
      }
    }

    const citations = sources.map(
      (s, idx) => `[${idx + 1}] ${s.title} — ${s.uri}`
    );

    const inputTokens =
      response.usageMetadata?.promptTokenCount ?? estimateTokens(params.query);
    const outputTokens =
      response.usageMetadata?.candidatesTokenCount ?? estimateTokens(analysisMarkdown);

    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: `research_${params.mode}`,
      inputTokens,
      outputTokens,
      latencyMs: Date.now() - startedAt,
      status: 'success',
    });

    return {
      analysisMarkdown,
      sources,
      citations,
      modelUsed: usedModel,
      tokensUsed: inputTokens + outputTokens,
    };
  } catch (err) {
    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: `research_${params.mode}`,
      inputTokens: estimateTokens(params.query),
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
    });
    throw formatGeminiError(err);
  }
}

export async function generateGeminiCreativeSpec(params: {
  userId: string;
  modality: 'image' | 'video' | 'audio';
  subType: string;
  aspectRatio: string;
  prompt: string;
  referenceParts?: Array<{
    fileName: string;
    roleLabel: string;
    mimeType: string;
    storagePath: string;
  }>;
}): Promise<{ text: string; modelUsed: string; tokensUsed: number; latencyMs: number }> {
  const ai = createGeminiClient();
  const primaryModel = 'gemini-4-hydrogen';
  const startedAt = Date.now();
  const uploadsRoot = path.resolve(UPLOADS_DIR);

  const parts: Part[] = [];
  for (const [idx, ref] of (params.referenceParts || []).entries()) {
    const fullPath = path.resolve(uploadsRoot, path.basename(ref.storagePath));
    if (fullPath.startsWith(uploadsRoot + path.sep) && fs.existsSync(fullPath)) {
      const buffer = fs.readFileSync(fullPath);
      parts.push({
        text: `Reference Image ${idx + 1} (${ref.roleLabel || ref.fileName}):`,
      });
      parts.push({
        inlineData: {
          mimeType: ref.mimeType,
          data: buffer.toString('base64'),
        },
      });
    }
  }

  parts.push({
    text: `Target Modality: ${params.modality} (${params.subType})\nTarget Aspect Ratio: ${params.aspectRatio}\nCreative Prompt: ${params.prompt}`,
  });

  const systemInstruction = `You are the RAHBAR Creative Studio Director for ${params.modality} (${params.subType}).
If reference images are provided, analyze them carefully (pose, subject features, composition, lighting, color grading, outfit, background) and explain how each reference maps into the ${params.aspectRatio} frame.
Generate:
1. Reference Image Analysis (if images were attached)
2. Refined Production Prompt (optimized for ${params.aspectRatio})
3. Shot Composition, Lighting & Camera Specification
4. Actionable Rendering / Export Checklist.`;

  let usedModel = primaryModel;
  try {
    const attempts: Array<{ model: string; delayMs: number }> = [
      { model: primaryModel, delayMs: 0 },
      { model: primaryModel, delayMs: 650 },
      { model: 'gemini-3.1-flash-lite', delayMs: 1350 },
      { model: 'gemini-3.1-flash-lite', delayMs: 2100 },
    ];
    let response;
    let lastErr: unknown = null;
    for (const attempt of attempts) {
      if (attempt.delayMs > 0) await sleep(attempt.delayMs);
      usedModel = attempt.model;
      try {
        response = await ai.models.generateContent({
          model: attempt.model,
          contents: parts,
          config: {
            systemInstruction,
            thinkingConfig: {
              thinkingLevel:
                attempt.model === 'gemini-3.1-flash-lite'
                  ? ThinkingLevel.MINIMAL
                  : ThinkingLevel.LOW,
            },
          },
        });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (!isRateLimitOrTransient(err)) throw err;
      }
    }
    if (!response) {
      throw lastErr || new Error('Creative blueprint generation failed.');
    }

    const text = response.text || '';
    const inputTokens =
      response.usageMetadata?.promptTokenCount ?? estimateTokens(params.prompt);
    const outputTokens =
      response.usageMetadata?.candidatesTokenCount ?? estimateTokens(text);
    const latencyMs = Date.now() - startedAt;

    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: `creative_blueprint_${params.modality}`,
      inputTokens,
      outputTokens,
      latencyMs,
      status: 'success',
    });

    return {
      text,
      modelUsed: usedModel,
      tokensUsed: inputTokens + outputTokens,
      latencyMs,
    };
  } catch (err) {
    recordUsage({
      userId: params.userId,
      modelId: usedModel,
      operation: `creative_blueprint_${params.modality}`,
      inputTokens: estimateTokens(params.prompt),
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
    });
    throw formatGeminiError(err);
  }
}

