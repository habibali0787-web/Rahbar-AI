import fs from 'fs';
import path from 'path';
import {
  AgentConfig,
  AgentRun,
  ApiUsageRecord,
  AuditLogEntry,
  ChatMessage,
  CommunicationDraft,
  ConnectedAccount,
  Conversation,
  CreativeJob,
  MediaAsset,
  MemoryItem,
  NotificationItem,
  Project,
  ResearchSession,
  ScheduledTask,
  SocialDraft,
  TaskApproval,
  TaskItem,
  UserPreferences,
  UserProfile,
  VerifiedContact,
} from '../../src/types/rahbar.ts';
import { getEnvConfig } from '../config/env.ts';

export const SUPABASE_MEDIA_BUCKET = 'rahbar-media';

interface SupabaseClientConfig {
  url: string;
  key: string;
  hasSupabase: boolean;
}

function getSupabaseRestConfig(): SupabaseClientConfig {
  const cfg = getEnvConfig();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return {
    url: cfg.supabaseUrl,
    key: serviceKey || cfg.supabaseAnonKey,
    hasSupabase: cfg.hasSupabase && Boolean(serviceKey || cfg.supabaseAnonKey),
  };
}

function buildHeaders(
  key: string,
  userId?: string,
  email?: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...extra,
  };
  if (userId) headers['x-rahbar-user-id'] = userId;
  if (email) headers['x-rahbar-user-email'] = email.toLowerCase();
  return headers;
}

export interface SupabaseSyncStatus {
  configured: boolean;
  tablesReady: boolean;
  bucketReady: boolean;
  lastError: string | null;
  lastSyncAt: string | null;
  host: string | null;
}

const syncStatus: SupabaseSyncStatus = {
  configured: false,
  tablesReady: false,
  bucketReady: false,
  lastError: null,
  lastSyncAt: null,
  host: null,
};

export function getSupabaseSyncStatus(): SupabaseSyncStatus {
  const cfg = getSupabaseRestConfig();
  syncStatus.configured = cfg.hasSupabase;
  syncStatus.host = cfg.url ? new URL(cfg.url).hostname : null;
  return { ...syncStatus };
}

export function getSupabaseSetupSql(): string {
  const sqlPath = path.resolve(
    process.cwd(),
    'supabase/migrations/002_rahbar_supabase_sync.sql'
  );
  if (fs.existsSync(sqlPath)) {
    return fs.readFileSync(sqlPath, 'utf8');
  }
  return '';
}

export async function checkSupabaseSyncHealth(): Promise<SupabaseSyncStatus> {
  const cfg = getSupabaseRestConfig();
  syncStatus.configured = cfg.hasSupabase;
  syncStatus.host = cfg.url ? new URL(cfg.url).hostname : null;
  if (!cfg.hasSupabase) {
    syncStatus.tablesReady = false;
    syncStatus.bucketReady = false;
    syncStatus.lastError = 'SUPABASE_URL or SUPABASE_ANON_KEY is not configured.';
    return getSupabaseSyncStatus();
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const [tableRes, bucketRes] = await Promise.all([
      fetch(`${cfg.url}/rest/v1/conversations?select=id&limit=1`, {
        headers: buildHeaders(cfg.key),
        signal: controller.signal,
      }),
      fetch(`${cfg.url}/storage/v1/bucket/${SUPABASE_MEDIA_BUCKET}`, {
        headers: buildHeaders(cfg.key),
        signal: controller.signal,
      }),
    ]);
    clearTimeout(timer);

    if (tableRes.ok) {
      syncStatus.tablesReady = true;
      syncStatus.lastError = null;
    } else {
      const txt = await tableRes.text().catch(() => '');
      syncStatus.tablesReady = false;
      syncStatus.lastError = txt.includes('PGRST205')
        ? 'Run the Supabase SQL setup script once in your Supabase SQL Editor to create all tables.'
        : `Supabase table check HTTP ${tableRes.status}`;
    }

    syncStatus.bucketReady = bucketRes.ok;
  } catch (err) {
    syncStatus.lastError =
      err instanceof Error ? err.message : 'Unable to reach Supabase.';
  }
  return getSupabaseSyncStatus();
}

async function supabaseRequest(
  pathAndQuery: string,
  options: {
    method?: string;
    userId?: string;
    email?: string;
    body?: unknown;
    prefer?: string;
  } = {}
): Promise<Response | null> {
  const cfg = getSupabaseRestConfig();
  if (!cfg.hasSupabase) return null;

  const extra: Record<string, string> = {};
  if (options.prefer) extra['Prefer'] = options.prefer;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${cfg.url}/rest/v1/${pathAndQuery}`, {
      method: options.method || 'GET',
      headers: buildHeaders(cfg.key, options.userId, options.email, extra),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      syncStatus.tablesReady = true;
      syncStatus.lastSyncAt = new Date().toISOString();
      syncStatus.lastError = null;
    } else {
      const txt = await res.text().catch(() => '');
      if (txt.includes('PGRST205') || res.status === 404) {
        syncStatus.tablesReady = false;
        syncStatus.lastError =
          'Run the Supabase SQL setup script once in Supabase SQL Editor to enable cloud table storage.';
      } else {
        syncStatus.lastError = `Supabase sync HTTP ${res.status}: ${txt.slice(0, 180)}`;
      }
      return null;
    }
    return res;
  } catch (err) {
    clearTimeout(timer);
    syncStatus.lastError =
      err instanceof Error ? err.message : 'Supabase sync network error';
    return null;
  }
}

export function queueSupabaseUpsert(
  table: string,
  userId: string,
  rows: Record<string, unknown> | Array<Record<string, unknown>>,
  options?: { email?: string; onConflict?: string }
) {
  const list = Array.isArray(rows) ? rows : [rows];
  if (list.length === 0) return;
  const conflict = options?.onConflict || 'id';
  void supabaseRequest(`${table}?on_conflict=${encodeURIComponent(conflict)}`, {
    method: 'POST',
    userId,
    email: options?.email,
    body: list,
    prefer: 'resolution=merge-duplicates,return=minimal',
  });
}

export function queueSupabaseDelete(
  table: string,
  userId: string,
  column: string,
  value: string
) {
  if (!value) return;
  void supabaseRequest(
    `${table}?${encodeURIComponent(column)}=eq.${encodeURIComponent(value)}&user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'DELETE',
      userId,
      prefer: 'return=minimal',
    }
  );
}

// ─── Storage Upload & Delete (Low-KB Public URLs) ─────────────────────────────

export async function uploadToSupabaseStorage(params: {
  userId: string;
  folder: string;
  storageFileName: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{
  storageBucket: string;
  storagePath: string;
  publicUrl: string | null;
}> {
  const cfg = getSupabaseRestConfig();
  const safeFolder = params.folder.replace(/[^a-zA-Z0-9_-]/g, '_') || 'root';
  const safeFile = path.basename(params.storageFileName);
  const objectPath = `${params.userId}/${safeFolder}/${safeFile}`;

  if (!cfg.hasSupabase) {
    return {
      storageBucket: SUPABASE_MEDIA_BUCKET,
      storagePath: safeFile,
      publicUrl: null,
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(
      `${cfg.url}/storage/v1/object/${SUPABASE_MEDIA_BUCKET}/${objectPath}`,
      {
        method: 'POST',
        headers: {
          apikey: cfg.key,
          Authorization: `Bearer ${cfg.key}`,
          'Content-Type': params.mimeType,
          'x-upsert': 'true',
          'x-rahbar-user-id': params.userId,
        },
        body: new Uint8Array(params.buffer),
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (res.ok) {
      syncStatus.bucketReady = true;
      const publicUrl = `${cfg.url}/storage/v1/object/public/${SUPABASE_MEDIA_BUCKET}/${objectPath}`;
      return {
        storageBucket: SUPABASE_MEDIA_BUCKET,
        storagePath: objectPath,
        publicUrl,
      };
    }
    const errText = await res.text().catch(() => '');
    syncStatus.lastError = `Storage upload HTTP ${res.status}: ${errText.slice(0, 140)}`;
  } catch (err) {
    syncStatus.lastError =
      err instanceof Error ? err.message : 'Supabase storage upload error';
  }

  return {
    storageBucket: SUPABASE_MEDIA_BUCKET,
    storagePath: safeFile,
    publicUrl: null,
  };
}

export async function deleteFromSupabaseStorage(
  userId: string,
  storagePath: string
): Promise<void> {
  const cfg = getSupabaseRestConfig();
  if (!cfg.hasSupabase || !storagePath || !storagePath.includes('/')) return;
  try {
    await fetch(
      `${cfg.url}/storage/v1/object/${SUPABASE_MEDIA_BUCKET}/${storagePath}`,
      {
        method: 'DELETE',
        headers: {
          apikey: cfg.key,
          Authorization: `Bearer ${cfg.key}`,
          'x-rahbar-user-id': userId,
        },
      }
    );
  } catch {
    // Non-blocking storage cleanup
  }
}

// ─── Row Mappers (Compact Low-KB Column Formats) ─────────────────────────────

export const mapProfileRow = (p: UserProfile) => ({
  id: p.id,
  email: p.email,
  full_name: p.fullName,
  avatar_url: p.avatarUrl,
  role: p.role,
  timezone: p.timezone,
  language: p.language,
  created_at: p.createdAt,
  updated_at: p.updatedAt,
});

export const mapPreferenceRow = (p: UserPreferences) => ({
  id: p.id,
  user_id: p.userId,
  theme: p.theme,
  default_model: p.defaultModel,
  require_approval_for_external: p.requireApprovalForExternal,
  memory_enabled: p.memoryEnabled,
  notifications_enabled: p.notificationsEnabled,
  sidebar_collapsed: p.sidebarCollapsed,
  updated_at: p.updatedAt,
});

export const mapProjectRow = (p: Project) => ({
  id: p.id,
  user_id: p.userId,
  name: p.name,
  description: (p.description || '').slice(0, 1000),
  status: p.status,
  color: p.color,
  system_context: (p.systemContext || '').slice(0, 2000),
  created_at: p.createdAt,
  updated_at: p.updatedAt,
});

export const mapConversationRow = (c: Conversation) => ({
  id: c.id,
  user_id: c.userId,
  project_id: c.projectId,
  title: c.title.slice(0, 200),
  model_id: c.modelId,
  memory_enabled: c.memoryEnabled,
  rolling_summary: (c.rollingSummary || '').slice(0, 1200),
  last_message_at: c.lastMessageAt,
  created_at: c.createdAt,
  updated_at: c.updatedAt,
});

export const mapMessageRow = (m: ChatMessage) => ({
  id: m.id,
  conversation_id: m.conversationId,
  user_id: m.userId,
  role: m.role,
  content: m.content,
  model_id: m.modelId ?? null,
  provider: m.provider ?? null,
  attachments: (m.attachments || []).map((a) => ({
    id: a.id,
    fileName: a.fileName,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    fileAssetId: a.fileAssetId,
    url: a.url,
  })),
  sources: (m.sources || []).slice(0, 5),
  tokens_used: m.tokensUsed || 0,
  latency_ms: m.latencyMs || 0,
  created_at: m.createdAt,
});

export const mapAgentRow = (a: AgentConfig) => ({
  id: a.id,
  user_id: a.userId,
  slug: a.slug,
  name: a.name,
  specialty: a.specialty,
  description: a.description,
  system_instructions: a.systemInstructions,
  allowed_tools: a.allowedTools,
  preferred_model: a.preferredModel,
  status: a.status,
  is_enabled: a.isEnabled,
  created_at: a.createdAt,
  updated_at: a.updatedAt,
});

export const mapTaskRow = (t: TaskItem) => ({
  id: t.id,
  user_id: t.userId,
  project_id: t.projectId,
  agent_id: t.agentId,
  title: t.title,
  instruction: t.instruction,
  intent: t.intent,
  priority: t.priority,
  status: t.status,
  plan_steps: t.planSteps || [],
  result_summary: t.resultSummary,
  verification_notes: t.verificationNotes,
  error_message: t.errorMessage,
  requires_approval: t.requiresApproval,
  created_at: t.createdAt,
  updated_at: t.updatedAt,
});

export const mapAgentRunRow = (r: AgentRun) => ({
  id: r.id,
  user_id: r.userId,
  agent_id: r.agentId,
  agent_name: r.agentName,
  task_id: r.taskId,
  status: r.status,
  input_prompt: r.inputPrompt,
  output_summary: r.outputSummary,
  tool_calls: r.toolCalls || [],
  model_used: r.modelUsed,
  tokens_used: r.tokensUsed || 0,
  duration_ms: r.durationMs || 0,
  error_message: r.errorMessage,
  created_at: r.createdAt,
});

export const mapScheduleRow = (s: ScheduledTask) => ({
  id: s.id,
  user_id: s.userId,
  project_id: s.projectId,
  title: s.title,
  instruction: s.instruction,
  schedule_type: s.scheduleType,
  cron_expression: s.cronExpression,
  timezone: s.timezone,
  priority: s.priority,
  is_paused: s.isPaused,
  next_run_at: s.nextRunAt,
  last_run_at: s.lastRunAt,
  last_status: s.lastStatus,
  run_count: s.runCount || 0,
  created_at: s.createdAt,
  updated_at: s.updatedAt,
});

export const mapApprovalRow = (a: TaskApproval) => ({
  id: a.id,
  user_id: a.userId,
  task_id: a.taskId,
  action_type: a.actionType,
  summary: a.summary,
  payload: a.payload || {},
  decision: a.decision,
  decided_at: a.decidedAt,
  created_at: a.createdAt,
});

export const mapConnectedAccountRow = (c: ConnectedAccount) => ({
  id: c.id,
  user_id: c.userId,
  provider_key: c.providerKey,
  provider_name: c.providerName,
  category: c.category,
  status: c.status,
  account_label: c.accountLabel,
  handle: c.handle ?? null,
  profile_url: c.profileUrl ?? null,
  connection_method: c.connectionMethod ?? null,
  has_credentials: Boolean(c.hasCredentials),
  is_custom: Boolean(c.isCustom),
  is_primary: Boolean(c.isPrimary),
  scopes: c.scopes || [],
  details: c.details || '',
  last_verified_at: c.lastVerifiedAt,
});

export const mapMemoryRow = (m: MemoryItem) => ({
  id: m.id,
  user_id: m.userId,
  project_id: m.projectId,
  category: m.category,
  content: m.content,
  source: m.source,
  created_at: m.createdAt,
});

export const mapResearchRow = (r: ResearchSession) => ({
  id: r.id,
  user_id: r.userId,
  project_id: r.projectId,
  query: r.query,
  mode: r.mode,
  analysis_markdown: r.analysisMarkdown,
  sources: (r.sources || []).slice(0, 8),
  citations: (r.citations || []).slice(0, 8),
  notes: r.notes || '',
  model_used: r.modelUsed,
  created_at: r.createdAt,
});

export const mapCreativeJobRow = (j: CreativeJob) => ({
  id: j.id,
  user_id: j.userId,
  modality: j.modality,
  sub_type: j.subType,
  aspect_ratio: j.aspectRatio || '1:1',
  prompt: j.prompt,
  generated_brief: j.generatedBrief,
  reference_images: (j.referenceImages || []).map((r) => ({
    assetId: r.assetId,
    fileName: r.fileName,
    mimeType: r.mimeType,
    roleLabel: r.roleLabel,
    url: r.url,
    sizeKb: r.sizeKb,
  })),
  model_used: j.modelUsed || 'gemini-3.5-flash-lite',
  status: j.status,
  provider_required: j.providerRequired,
  output_url: j.outputUrl,
  storage_path: j.storagePath ?? null,
  size_kb: j.sizeKb ?? 0,
  created_at: j.createdAt,
});

export const mapSocialDraftRow = (d: SocialDraft) => ({
  id: d.id,
  user_id: d.userId,
  platform: d.platform,
  account_id: d.accountId ?? null,
  account_label: d.accountLabel ?? null,
  title: d.title,
  caption: d.caption,
  hashtags: d.hashtags || [],
  scheduled_for: d.scheduledFor,
  status: d.status,
  created_at: d.createdAt,
});

export const mapContactRow = (c: VerifiedContact) => ({
  id: c.id,
  user_id: c.userId,
  name: c.name,
  channel: c.channel,
  handle: c.handle,
  is_verified: c.isVerified,
  created_at: c.createdAt,
});

export const mapCommDraftRow = (d: CommunicationDraft) => ({
  id: d.id,
  user_id: d.userId,
  contact_id: d.contactId,
  recipient_name: d.recipientName,
  recipient_handle: d.recipientHandle,
  channel: d.channel,
  subject: d.subject,
  body: d.body,
  scheduled_for: d.scheduledFor,
  status: d.status,
  created_at: d.createdAt,
});

export const mapMediaAssetRow = (a: MediaAsset) => ({
  id: a.id,
  user_id: a.userId,
  project_id: a.projectId,
  file_name: a.fileName,
  mime_type: a.mimeType,
  size_bytes: a.sizeBytes,
  folder: a.folder,
  media_kind: a.mediaKind,
  storage_bucket: a.storageBucket || SUPABASE_MEDIA_BUCKET,
  storage_path: a.storagePath,
  public_url: a.publicUrl ?? null,
  created_at: a.createdAt,
});

export const mapNotificationRow = (n: NotificationItem) => ({
  id: n.id,
  user_id: n.userId,
  title: n.title,
  message: n.message,
  severity: n.severity,
  is_read: n.isRead,
  created_at: n.createdAt,
});

export const mapApiUsageRow = (u: ApiUsageRecord) => ({
  id: u.id,
  user_id: u.userId,
  provider: u.provider,
  model_id: u.modelId,
  operation: u.operation,
  input_tokens: u.inputTokens,
  output_tokens: u.outputTokens,
  total_tokens: u.totalTokens,
  estimated_cost_usd: u.estimatedCostUsd,
  latency_ms: u.latencyMs,
  status: u.status,
  created_at: u.createdAt,
});

export const mapAuditLogRow = (l: AuditLogEntry) => ({
  id: l.id,
  user_id: l.userId,
  action: l.action,
  resource_type: l.resourceType,
  resource_id: l.resourceId,
  details: l.details,
  created_at: l.createdAt,
});

export async function fetchUserRowsFromSupabase(
  table: string,
  userId: string,
  extraQuery = ''
): Promise<Array<Record<string, unknown>> | null> {
  const res = await supabaseRequest(
    `${table}?user_id=eq.${encodeURIComponent(userId)}${extraQuery}`,
    { userId }
  );
  if (!res) return null;
  try {
    return (await res.json()) as Array<Record<string, unknown>>;
  } catch {
    return null;
  }
}

export async function findSupabaseProfileByEmail(
  email: string
): Promise<UserProfile | null> {
  const res = await supabaseRequest(
    `profiles?email=eq.${encodeURIComponent(email.toLowerCase())}&limit=1`,
    { email }
  );
  if (!res) return null;
  try {
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      email: String(r.email),
      fullName: String(r.full_name || ''),
      avatarUrl: String(
        r.avatar_url || '/src/assets/images/avatar_rahbar_user_1794837240179.jpg'
      ),
      role: r.role === 'member' ? 'member' : 'owner',
      timezone: String(r.timezone || 'UTC'),
      language: String(r.language || 'en'),
      createdAt: String(r.created_at || new Date().toISOString()),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}
