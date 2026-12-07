import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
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
import {
  fetchUserRowsFromSupabase,
  findSupabaseProfileByEmail,
  mapAgentRow,
  mapAgentRunRow,
  mapApprovalRow,
  mapAuditLogRow,
  mapCommDraftRow,
  mapConnectedAccountRow,
  mapContactRow,
  mapConversationRow,
  mapCreativeJobRow,
  mapMediaAssetRow,
  mapMemoryRow,
  mapMessageRow,
  mapNotificationRow,
  mapPreferenceRow,
  mapProfileRow,
  mapProjectRow,
  mapResearchRow,
  mapScheduleRow,
  mapSocialDraftRow,
  mapTaskRow,
  queueSupabaseUpsert,
} from './supabaseSync.ts';

export interface RahbarDatabase {
  profiles: UserProfile[];
  preferences: UserPreferences[];
  projects: Project[];
  conversations: Conversation[];
  messages: ChatMessage[];
  agents: AgentConfig[];
  agentRuns: AgentRun[];
  tasks: TaskItem[];
  scheduledTasks: ScheduledTask[];
  taskApprovals: TaskApproval[];
  connectedAccounts: ConnectedAccount[];
  mediaAssets: MediaAsset[];
  apiUsage: ApiUsageRecord[];
  memories: MemoryItem[];
  researchSessions: ResearchSession[];
  creativeJobs: CreativeJob[];
  socialDrafts: SocialDraft[];
  verifiedContacts: VerifiedContact[];
  communicationDrafts: CommunicationDraft[];
  notifications: NotificationItem[];
  auditLogs: AuditLogEntry[];
  schemaVersion?: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'rahbar_db.json');

function ensureStorageDirs() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
}

function emptyDb(): RahbarDatabase {
  return {
    profiles: [],
    preferences: [],
    projects: [],
    conversations: [],
    messages: [],
    agents: [],
    agentRuns: [],
    tasks: [],
    scheduledTasks: [],
    taskApprovals: [],
    connectedAccounts: [],
    mediaAssets: [],
    apiUsage: [],
    memories: [],
    researchSessions: [],
    creativeJobs: [],
    socialDrafts: [],
    verifiedContacts: [],
    communicationDrafts: [],
    notifications: [],
    auditLogs: [],
    schemaVersion: 3,
  };
}

let memoryStore: RahbarDatabase | null = null;

export function getDb(): RahbarDatabase {
  ensureStorageDirs();
  if (memoryStore) return memoryStore;
  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<RahbarDatabase>;
      memoryStore = { ...emptyDb(), ...parsed, schemaVersion: parsed.schemaVersion ?? 1 };
      if ((memoryStore.schemaVersion ?? 1) < 3) {
        const legacyModels = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
        for (const pref of memoryStore.preferences) {
          if (legacyModels.has(pref.defaultModel)) {
            pref.defaultModel = 'gemini-3.5-flash-lite';
          }
        }
        for (const agent of memoryStore.agents) {
          if (legacyModels.has(agent.preferredModel)) {
            agent.preferredModel = 'gemini-3.5-flash-lite';
          }
        }
        for (const conv of memoryStore.conversations) {
          if (legacyModels.has(conv.modelId)) {
            conv.modelId = 'gemini-3.5-flash-lite';
          }
        }
        memoryStore.messages = memoryStore.messages.filter(
          (m) => !(m.role === 'assistant' && m.content.trim() === '[Generation stopped]')
        );
        memoryStore.schemaVersion = 3;
        saveDb();
      }
      return memoryStore;
    } catch (err) {
      console.error('Failed to read database file, initializing clean store:', err);
    }
  }
  memoryStore = emptyDb();
  saveDb();
  return memoryStore;
}

export function saveDb() {
  ensureStorageDirs();
  if (!memoryStore) return;
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(memoryStore, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

const SPECIALIZED_AGENT_TEMPLATES: Array<{
  slug: string;
  name: string;
  specialty: string;
  description: string;
  systemInstructions: string;
  allowedTools: string[];
}> = [
  {
    slug: 'research-agent',
    name: 'Research Agent',
    specialty: 'Web & Academic Intelligence',
    description:
      'Conducts grounded web searches, extracts verified citations, and synthesizes structured research briefs.',
    systemInstructions:
      'You are the RAHBAR Research Agent. Always distinguish verified source URLs from your analytical synthesis. Never invent citations.',
    allowedTools: ['web_research', 'save_memory', 'create_task'],
  },
  {
    slug: 'writing-agent',
    name: 'Writing Agent',
    specialty: 'Editorial & Executive Prose',
    description:
      'Drafts reports, documentation, executive memos, and structured specifications tailored to project context.',
    systemInstructions:
      'You are the RAHBAR Writing Agent. Deliver crisp, structured, audience-ready prose without filler.',
    allowedTools: ['save_memory', 'create_task'],
  },
  {
    slug: 'creative-agent',
    name: 'Creative Agent',
    specialty: 'Visual & Brand Direction',
    description:
      'Crafts art direction briefs, poster concepts, thumbnail specifications, and creative studio prompts.',
    systemInstructions:
      'You are the RAHBAR Creative Agent. Generate precise, production-ready creative direction and prompt specifications.',
    allowedTools: ['create_task', 'save_memory'],
  },
  {
    slug: 'video-agent',
    name: 'Video Agent',
    specialty: 'Short-Form & Script Production',
    description:
      'Produces video scripts, shot lists, Reels/Shorts storyboards, voiceover cues, and subtitle timelines.',
    systemInstructions:
      'You are the RAHBAR Video Agent. Break concepts into timed scenes, voiceover scripts, and visual cues.',
    allowedTools: ['create_task', 'save_memory'],
  },
  {
    slug: 'social-media-agent',
    name: 'Social Media Agent',
    specialty: 'Multi-Platform Publishing',
    description:
      'Prepares platform-specific social drafts, captions, hashtags, and approval-gated publishing schedules.',
    systemInstructions:
      'You are the RAHBAR Social Media Agent. Draft platform-tailored content and always require approval before publishing.',
    allowedTools: ['draft_social_post', 'create_task'],
  },
  {
    slug: 'communication-agent',
    name: 'Communication Agent',
    specialty: 'Verified Messaging & Outreach',
    description:
      'Composes email and messaging drafts exclusively for verified contacts with mandatory pre-send preview.',
    systemInstructions:
      'You are the RAHBAR Communication Agent. Never address unverified recipients and always route drafts for user approval.',
    allowedTools: ['draft_communication', 'create_task'],
  },
  {
    slug: 'coding-agent',
    name: 'Coding Agent',
    specialty: 'Software Architecture & Code',
    description:
      'Designs TypeScript/React/Node systems, writes clean modular code, and performs architectural reviews.',
    systemInstructions:
      'You are the RAHBAR Coding Agent. Produce secure, strongly-typed code and clear architectural trade-offs.',
    allowedTools: ['create_project', 'create_task', 'analyze_file'],
  },
  {
    slug: 'automation-agent',
    name: 'Automation Agent',
    specialty: 'Scheduled Workflows & Queues',
    description:
      'Converts natural language routines into recurring schedules with timezone awareness and retry safeguards.',
    systemInstructions:
      'You are the RAHBAR Automation Agent. Define deterministic schedules, priorities, and verification criteria.',
    allowedTools: ['schedule_automation', 'create_task'],
  },
  {
    slug: 'document-agent',
    name: 'Document Agent',
    specialty: 'File Parsing & Knowledge Extraction',
    description:
      'Analyzes uploaded workspace files, extracts key facts, and creates structured summaries.',
    systemInstructions:
      'You are the RAHBAR Document Agent. Ground every observation in the actual uploaded file contents.',
    allowedTools: ['analyze_file', 'save_memory', 'create_task'],
  },
  {
    slug: 'data-analysis-agent',
    name: 'Data Analysis Agent',
    specialty: 'Metrics & Quantitative Synthesis',
    description:
      'Evaluates structured datasets, usage metrics, and operational telemetry to surface actionable insights.',
    systemInstructions:
      'You are the RAHBAR Data Analysis Agent. Report exact figures and state explicit assumptions.',
    allowedTools: ['analyze_file', 'create_task', 'save_memory'],
  },
];

export function syncConnectedAccountsForUser(
  userId: string,
  supabaseCheck?: { ok: boolean; details: string }
) {
  const db = getDb();
  const cfg = getEnvConfig();
  const now = new Date().toISOString();

  // Remove deprecated non-Google AI providers if present from earlier sessions
  const removedProviders = new Set(['openai', 'claude', 'perplexity']);
  db.connectedAccounts = db.connectedAccounts.filter(
    (a) => !(a.userId === userId && removedProviders.has(a.providerKey))
  );

  const supabaseStatus: ConnectedAccount['status'] = cfg.hasSupabase
    ? supabaseCheck && !supabaseCheck.ok
      ? 'error'
      : 'connected'
    : 'configuration_required';

  const supabaseDetails = cfg.hasSupabase
    ? supabaseCheck?.details ||
      `Connected to Supabase (${new URL(cfg.supabaseUrl).hostname}) via SUPABASE_URL & SUPABASE_ANON_KEY.`
    : 'Set SUPABASE_URL and SUPABASE_ANON_KEY in Settings > Secrets.';

  // Core system integrations (AI + Database)
  const systemDefinitions: Array<{
    providerKey: string;
    providerName: string;
    category: ConnectedAccount['category'];
    status: ConnectedAccount['status'];
    accountLabel: string | null;
    scopes: string[];
    details: string;
  }> = [
    {
      providerKey: 'gemini',
      providerName: 'Google Gemini & Google Search',
      category: 'ai',
      status: cfg.hasGemini ? 'connected' : 'configuration_required',
      accountLabel: cfg.hasGemini ? 'Gemini 4 + Google Search Grounding' : null,
      scopes: ['generateContent', 'streamGenerateContent', 'googleSearchGrounding'],
      details: cfg.hasGemini
        ? 'Active server-side AI engine. All chat, research, and agent answers use Google Gemini & Google Search.'
        : 'Set GEMINI_API_KEY in Settings > Secrets.',
    },
    {
      providerKey: 'supabase',
      providerName: 'Supabase (URL & Anon Key)',
      category: 'database',
      status: supabaseStatus,
      accountLabel: cfg.hasSupabase ? new URL(cfg.supabaseUrl).hostname : null,
      scopes: ['rest_api', 'auth', 'storage'],
      details: supabaseDetails,
    },
  ];

  for (const def of systemDefinitions) {
    const existing = db.connectedAccounts.find(
      (a) => a.userId === userId && a.providerKey === def.providerKey
    );
    if (existing) {
      existing.providerName = def.providerName;
      existing.status = def.status;
      existing.accountLabel = def.accountLabel;
      existing.scopes = def.scopes;
      existing.details = def.details;
      existing.connectionMethod = 'server_secret';
      existing.lastVerifiedAt = def.status === 'connected' ? now : existing.lastVerifiedAt;
    } else {
      db.connectedAccounts.push({
        id: uuidv4(),
        userId,
        providerKey: def.providerKey,
        providerName: def.providerName,
        category: def.category,
        status: def.status,
        accountLabel: def.accountLabel,
        connectionMethod: 'server_secret',
        scopes: def.scopes,
        details: def.details,
        lastVerifiedAt: def.status === 'connected' ? now : null,
      });
    }
  }

  // Baseline social & communication slots only when user hasn't added any account for that provider yet
  const baselineChannels: Array<{
    providerKey: string;
    providerName: string;
    category: ConnectedAccount['category'];
    scopes: string[];
    details: string;
  }> = [
    {
      providerKey: 'youtube',
      providerName: 'YouTube Channel',
      category: 'social',
      scopes: ['youtube.readonly', 'youtube.upload'],
      details: 'Add your YouTube channel handle/URL or connect with a YouTube OAuth access token.',
    },
    {
      providerKey: 'instagram',
      providerName: 'Instagram Account',
      category: 'social',
      scopes: ['instagram_basic', 'instagram_content_publish'],
      details: 'Add one or more Instagram accounts via @username or Instagram Graph API token.',
    },
    {
      providerKey: 'facebook',
      providerName: 'Facebook Page',
      category: 'social',
      scopes: ['pages_manage_posts', 'pages_read_engagement'],
      details: 'Link your Facebook Page or connect with a Meta Graph API token.',
    },
    {
      providerKey: 'whatsapp',
      providerName: 'WhatsApp Business',
      category: 'communication',
      scopes: ['whatsapp_business_messaging'],
      details: 'Link WhatsApp Business number or connect Cloud API credentials.',
    },
    {
      providerKey: 'telegram',
      providerName: 'Telegram Bot / Channel',
      category: 'communication',
      scopes: ['bot.sendMessage'],
      details: 'Connect with your Telegram Bot Token or link a channel handle.',
    },
    {
      providerKey: 'gmail',
      providerName: 'Gmail / Google Account',
      category: 'communication',
      scopes: ['gmail.compose', 'gmail.send'],
      details: 'Connect your Google / Gmail account.',
    },
  ];

  for (const ch of baselineChannels) {
    const hasAnyForProvider = db.connectedAccounts.some(
      (a) => a.userId === userId && a.providerKey === ch.providerKey
    );
    if (!hasAnyForProvider) {
      db.connectedAccounts.push({
        id: uuidv4(),
        userId,
        providerKey: ch.providerKey,
        providerName: ch.providerName,
        category: ch.category,
        status: 'not_connected',
        accountLabel: null,
        handle: null,
        profileUrl: null,
        connectionMethod: undefined,
        hasCredentials: false,
        isCustom: false,
        isPrimary: false,
        scopes: ch.scopes,
        details: ch.details,
        lastVerifiedAt: null,
      });
    }
  }

  saveDb();
  const syncedAccounts = db.connectedAccounts.filter((a) => a.userId === userId);
  if (syncedAccounts.length > 0 && db.profiles.some((p) => p.id === userId)) {
    queueSupabaseUpsert('connected_accounts', userId, syncedAccounts.map(mapConnectedAccountRow));
  }
}

export function ensureUserProvisioned(email: string, fullName?: string): UserProfile {
  const db = getDb();
  const normalizedEmail = email.trim().toLowerCase();
  let profile = db.profiles.find((p) => p.email.toLowerCase() === normalizedEmail);
  const now = new Date().toISOString();

  if (!profile) {
    profile = {
      id: uuidv4(),
      email: normalizedEmail,
      fullName: fullName?.trim() || normalizedEmail.split('@')[0] || 'Workspace Owner',
      avatarUrl: '/src/assets/images/avatar_rahbar_user_1794837240179.jpg',
      role: 'owner',
      timezone: 'UTC',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    };
    db.profiles.push(profile);

    db.preferences.push({
      id: uuidv4(),
      userId: profile.id,
      theme: 'dark',
      defaultModel: 'gemini-3.5-flash-lite',
      requireApprovalForExternal: true,
      memoryEnabled: true,
      notificationsEnabled: true,
      sidebarCollapsed: false,
      updatedAt: now,
    });

    const coreProjectId = uuidv4();
    db.projects.push({
      id: coreProjectId,
      userId: profile.id,
      name: 'Personal OS Core',
      description: 'Default workspace for general commands, research, and automation workflows.',
      status: 'active',
      color: '#3B82F6',
      systemContext: 'Prioritize clarity, accuracy, and verified tool execution.',
      createdAt: now,
      updatedAt: now,
    });

    for (const tmpl of SPECIALIZED_AGENT_TEMPLATES) {
      db.agents.push({
        id: uuidv4(),
        userId: profile.id,
        slug: tmpl.slug,
        name: tmpl.name,
        specialty: tmpl.specialty,
        description: tmpl.description,
        systemInstructions: tmpl.systemInstructions,
        allowedTools: tmpl.allowedTools,
        preferredModel: 'gemini-3.5-flash-lite',
        status: 'idle',
        isEnabled: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    db.notifications.push({
      id: uuidv4(),
      userId: profile.id,
      title: 'RAHBAR AI Workspace Ready',
      message:
        'Phase 1 operating environment initialized. Master Agent and 10 specialized modules are standing by.',
      severity: 'info',
      isRead: false,
      createdAt: now,
    });

    db.auditLogs.push({
      id: uuidv4(),
      userId: profile.id,
      action: 'WORKSPACE_PROVISIONED',
      resourceType: 'profile',
      resourceId: profile.id,
      details: `Provisioned workspace for ${normalizedEmail}`,
      createdAt: now,
    });

    saveDb();
  }

  syncConnectedAccountsForUser(profile.id);
  const owner = db.profiles.find((p) => p.id === profile.id);
  if (owner) {
    queueSupabaseUpsert('profiles', owner.id, mapProfileRow(owner), { email: owner.email });
    const pref = db.preferences.find((p) => p.userId === owner.id);
    if (pref) queueSupabaseUpsert('user_preferences', owner.id, mapPreferenceRow(pref));
    const userAgents = db.agents.filter((a) => a.userId === owner.id);
    if (userAgents.length > 0) queueSupabaseUpsert('agents', owner.id, userAgents.map(mapAgentRow));
    const userProjects = db.projects.filter((p) => p.userId === owner.id);
    if (userProjects.length > 0) queueSupabaseUpsert('projects', owner.id, userProjects.map(mapProjectRow));
    const userAccounts = db.connectedAccounts.filter((a) => a.userId === owner.id);
    if (userAccounts.length > 0) queueSupabaseUpsert('connected_accounts', owner.id, userAccounts.map(mapConnectedAccountRow));
  }
  return profile;
}

export function syncFullUserWorkspace(userId: string) {
  const db = getDb();
  const profile = db.profiles.find((p) => p.id === userId);
  if (!profile) return;

  queueSupabaseUpsert('profiles', userId, mapProfileRow(profile), { email: profile.email });
  const pref = db.preferences.find((p) => p.userId === userId);
  if (pref) queueSupabaseUpsert('user_preferences', userId, mapPreferenceRow(pref));

  const pushList = <T>(
    table: string,
    items: T[],
    mapper: (item: T) => Record<string, unknown>
  ) => {
    if (items.length > 0) {
      queueSupabaseUpsert(table, userId, items.map(mapper));
    }
  };

  pushList('projects', db.projects.filter((x) => x.userId === userId), mapProjectRow);
  pushList('agents', db.agents.filter((x) => x.userId === userId), mapAgentRow);
  pushList('connected_accounts', db.connectedAccounts.filter((x) => x.userId === userId), mapConnectedAccountRow);
  pushList('conversations', db.conversations.filter((x) => x.userId === userId), mapConversationRow);
  pushList('messages', db.messages.filter((x) => x.userId === userId), mapMessageRow);
  pushList('tasks', db.tasks.filter((x) => x.userId === userId), mapTaskRow);
  pushList('agent_runs', db.agentRuns.filter((x) => x.userId === userId).slice(0, 100), mapAgentRunRow);
  pushList('scheduled_tasks', db.scheduledTasks.filter((x) => x.userId === userId), mapScheduleRow);
  pushList('task_approvals', db.taskApprovals.filter((x) => x.userId === userId), mapApprovalRow);
  pushList('memories', db.memories.filter((x) => x.userId === userId), mapMemoryRow);
  pushList('research_sessions', db.researchSessions.filter((x) => x.userId === userId), mapResearchRow);
  pushList('creative_jobs', db.creativeJobs.filter((x) => x.userId === userId), mapCreativeJobRow);
  pushList('social_drafts', db.socialDrafts.filter((x) => x.userId === userId), mapSocialDraftRow);
  pushList('verified_contacts', db.verifiedContacts.filter((x) => x.userId === userId), mapContactRow);
  pushList('communication_drafts', db.communicationDrafts.filter((x) => x.userId === userId), mapCommDraftRow);
  pushList('media_assets', db.mediaAssets.filter((x) => x.userId === userId), mapMediaAssetRow);
  pushList('notifications', db.notifications.filter((x) => x.userId === userId).slice(0, 50), mapNotificationRow);
}

function mergeById<T extends { id: string }>(existing: T[], incoming: T[]) {
  const map = new Map<string, T>();
  for (const item of existing) map.set(item.id, item);
  for (const item of incoming) {
    if (!map.has(item.id)) map.set(item.id, item);
  }
  return Array.from(map.values());
}

export async function hydrateUserFromSupabaseByEmail(
  email: string
): Promise<UserProfile | null> {
  const { hasSupabase } = getEnvConfig();
  if (!hasSupabase) return null;

  const remoteProfile = await findSupabaseProfileByEmail(email);
  if (!remoteProfile) return null;

  const db = getDb();
  const uid = remoteProfile.id;
  if (!db.profiles.some((p) => p.id === uid)) {
    db.profiles.push(remoteProfile);
  }

  const [
    prefsRows,
    projRows,
    convRows,
    msgRows,
    agentRows,
    taskRows,
    runRows,
    schedRows,
    appRows,
    accRows,
    memRows,
    resRows,
    creRows,
    socRows,
    contactRows,
    commRows,
    mediaRows,
    notifRows,
  ] = await Promise.all([
    fetchUserRowsFromSupabase('user_preferences', uid),
    fetchUserRowsFromSupabase('projects', uid),
    fetchUserRowsFromSupabase('conversations', uid, '&order=last_message_at.desc'),
    fetchUserRowsFromSupabase('messages', uid, '&order=created_at.asc'),
    fetchUserRowsFromSupabase('agents', uid),
    fetchUserRowsFromSupabase('tasks', uid, '&order=created_at.desc'),
    fetchUserRowsFromSupabase('agent_runs', uid, '&order=created_at.desc&limit=100'),
    fetchUserRowsFromSupabase('scheduled_tasks', uid),
    fetchUserRowsFromSupabase('task_approvals', uid),
    fetchUserRowsFromSupabase('connected_accounts', uid),
    fetchUserRowsFromSupabase('memories', uid),
    fetchUserRowsFromSupabase('research_sessions', uid, '&order=created_at.desc'),
    fetchUserRowsFromSupabase('creative_jobs', uid, '&order=created_at.desc'),
    fetchUserRowsFromSupabase('social_drafts', uid, '&order=created_at.desc'),
    fetchUserRowsFromSupabase('verified_contacts', uid),
    fetchUserRowsFromSupabase('communication_drafts', uid, '&order=created_at.desc'),
    fetchUserRowsFromSupabase('media_assets', uid, '&order=created_at.desc'),
    fetchUserRowsFromSupabase('notifications', uid, '&order=created_at.desc&limit=50'),
  ]);

  if (prefsRows?.[0] && !db.preferences.some((p) => p.userId === uid)) {
    const r = prefsRows[0];
    db.preferences.push({
      id: String(r.id),
      userId: uid,
      theme: (r.theme as UserPreferences['theme']) || 'dark',
      defaultModel: String(r.default_model || 'gemini-3.5-flash-lite'),
      requireApprovalForExternal: Boolean(r.require_approval_for_external ?? true),
      memoryEnabled: Boolean(r.memory_enabled ?? true),
      notificationsEnabled: Boolean(r.notifications_enabled ?? true),
      sidebarCollapsed: Boolean(r.sidebar_collapsed ?? false),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    });
  }

  if (projRows) {
    db.projects = mergeById(
      db.projects,
      projRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        name: String(r.name),
        description: String(r.description || ''),
        status: (r.status as Project['status']) || 'active',
        color: String(r.color || '#3B82F6'),
        systemContext: String(r.system_context || ''),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at || r.created_at),
      }))
    );
  }

  if (convRows) {
    db.conversations = mergeById(
      db.conversations,
      convRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        projectId: r.project_id ? String(r.project_id) : null,
        title: String(r.title || 'New Conversation'),
        modelId: String(r.model_id || 'gemini-3.5-flash-lite'),
        memoryEnabled: Boolean(r.memory_enabled ?? true),
        rollingSummary: String(r.rolling_summary || ''),
        lastMessageAt: String(r.last_message_at || r.created_at),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at || r.created_at),
      }))
    );
  }

  if (msgRows) {
    db.messages = mergeById(
      db.messages,
      msgRows.map((r) => ({
        id: String(r.id),
        conversationId: String(r.conversation_id),
        userId: uid,
        role: (r.role as ChatMessage['role']) || 'user',
        content: String(r.content || ''),
        modelId: r.model_id ? String(r.model_id) : undefined,
        provider: (r.provider as ChatMessage['provider']) || undefined,
        attachments: Array.isArray(r.attachments) ? (r.attachments as ChatMessage['attachments']) : [],
        sources: Array.isArray(r.sources) ? (r.sources as ChatMessage['sources']) : undefined,
        tokensUsed: Number(r.tokens_used || 0),
        latencyMs: Number(r.latency_ms || 0),
        createdAt: String(r.created_at),
      }))
    );
  }

  if (agentRows) {
    db.agents = mergeById(
      db.agents,
      agentRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        slug: String(r.slug),
        name: String(r.name),
        specialty: String(r.specialty),
        description: String(r.description),
        systemInstructions: String(r.system_instructions),
        allowedTools: Array.isArray(r.allowed_tools) ? r.allowed_tools.map(String) : [],
        preferredModel: String(r.preferred_model || 'gemini-3.5-flash-lite'),
        status: (r.status as AgentConfig['status']) || 'idle',
        isEnabled: Boolean(r.is_enabled ?? true),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at || r.created_at),
      }))
    );
  }

  if (taskRows) {
    db.tasks = mergeById(
      db.tasks,
      taskRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        projectId: r.project_id ? String(r.project_id) : null,
        agentId: r.agent_id ? String(r.agent_id) : null,
        title: String(r.title),
        instruction: String(r.instruction),
        intent: String(r.intent || 'general'),
        priority: (r.priority as TaskItem['priority']) || 'medium',
        status: (r.status as TaskItem['status']) || 'created',
        planSteps: Array.isArray(r.plan_steps) ? (r.plan_steps as TaskItem['planSteps']) : [],
        resultSummary: r.result_summary ? String(r.result_summary) : null,
        verificationNotes: r.verification_notes ? String(r.verification_notes) : null,
        errorMessage: r.error_message ? String(r.error_message) : null,
        requiresApproval: Boolean(r.requires_approval),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at || r.created_at),
      }))
    );
  }

  if (runRows) {
    db.agentRuns = mergeById(
      db.agentRuns,
      runRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        agentId: String(r.agent_id),
        agentName: String(r.agent_name || 'Master Agent'),
        taskId: r.task_id ? String(r.task_id) : null,
        status: (r.status as AgentRun['status']) || 'completed',
        inputPrompt: String(r.input_prompt),
        outputSummary: r.output_summary ? String(r.output_summary) : null,
        toolCalls: Array.isArray(r.tool_calls) ? (r.tool_calls as AgentRun['toolCalls']) : [],
        modelUsed: String(r.model_used || 'gemini-3.5-flash-lite'),
        tokensUsed: Number(r.tokens_used || 0),
        durationMs: Number(r.duration_ms || 0),
        errorMessage: r.error_message ? String(r.error_message) : null,
        createdAt: String(r.created_at),
      }))
    );
  }

  if (schedRows) {
    db.scheduledTasks = mergeById(
      db.scheduledTasks,
      schedRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        projectId: r.project_id ? String(r.project_id) : null,
        title: String(r.title),
        instruction: String(r.instruction),
        scheduleType: (r.schedule_type as ScheduledTask['scheduleType']) || 'daily',
        cronExpression: r.cron_expression ? String(r.cron_expression) : null,
        timezone: String(r.timezone || 'UTC'),
        priority: (r.priority as ScheduledTask['priority']) || 'medium',
        isPaused: Boolean(r.is_paused),
        nextRunAt: r.next_run_at ? String(r.next_run_at) : null,
        lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
        lastStatus: r.last_status ? (String(r.last_status) as ScheduledTask['lastStatus']) : null,
        runCount: Number(r.run_count || 0),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at || r.created_at),
      }))
    );
  }

  if (appRows) {
    db.taskApprovals = mergeById(
      db.taskApprovals,
      appRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        taskId: String(r.task_id),
        actionType: String(r.action_type),
        summary: String(r.summary),
        payload: (r.payload as Record<string, unknown>) || {},
        decision: (r.decision as TaskApproval['decision']) || 'pending',
        decidedAt: r.decided_at ? String(r.decided_at) : null,
        createdAt: String(r.created_at),
      }))
    );
  }

  if (accRows) {
    db.connectedAccounts = mergeById(
      db.connectedAccounts,
      accRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        providerKey: String(r.provider_key),
        providerName: String(r.provider_name),
        category: (r.category as ConnectedAccount['category']) || 'social',
        status: (r.status as ConnectedAccount['status']) || 'not_connected',
        accountLabel: r.account_label ? String(r.account_label) : null,
        handle: r.handle ? String(r.handle) : null,
        profileUrl: r.profile_url ? String(r.profile_url) : null,
        connectionMethod: r.connection_method
          ? (String(r.connection_method) as ConnectedAccount['connectionMethod'])
          : undefined,
        hasCredentials: Boolean(r.has_credentials),
        isCustom: Boolean(r.is_custom),
        isPrimary: Boolean(r.is_primary),
        scopes: Array.isArray(r.scopes) ? r.scopes.map(String) : [],
        details: String(r.details || ''),
        lastVerifiedAt: r.last_verified_at ? String(r.last_verified_at) : null,
      }))
    );
  }

  if (memRows) {
    db.memories = mergeById(
      db.memories,
      memRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        projectId: r.project_id ? String(r.project_id) : null,
        category: (r.category as MemoryItem['category']) || 'fact',
        content: String(r.content),
        source: String(r.source || 'user'),
        createdAt: String(r.created_at),
      }))
    );
  }

  if (resRows) {
    db.researchSessions = mergeById(
      db.researchSessions,
      resRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        projectId: r.project_id ? String(r.project_id) : null,
        query: String(r.query),
        mode: (r.mode as ResearchSession['mode']) || 'web',
        analysisMarkdown: String(r.analysis_markdown || ''),
        sources: Array.isArray(r.sources) ? (r.sources as ResearchSession['sources']) : [],
        citations: Array.isArray(r.citations) ? r.citations.map(String) : [],
        notes: String(r.notes || ''),
        modelUsed: String(r.model_used || 'gemini-3.5-flash-lite'),
        createdAt: String(r.created_at),
      }))
    );
  }

  if (creRows) {
    db.creativeJobs = mergeById(
      db.creativeJobs,
      creRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        modality: (r.modality as CreativeJob['modality']) || 'image',
        subType: String(r.sub_type),
        aspectRatio: (r.aspect_ratio as CreativeJob['aspectRatio']) || '1:1',
        prompt: String(r.prompt),
        generatedBrief: String(r.generated_brief || ''),
        referenceImages: Array.isArray(r.reference_images)
          ? (r.reference_images as CreativeJob['referenceImages'])
          : [],
        modelUsed: r.model_used ? String(r.model_used) : 'gemini-3.5-flash-lite',
        status: (r.status as CreativeJob['status']) || 'configuration_required',
        providerRequired: String(r.provider_required || ''),
        outputUrl: r.output_url ? String(r.output_url) : null,
        storagePath: r.storage_path ? String(r.storage_path) : null,
        sizeKb: r.size_kb !== undefined ? Number(r.size_kb) : undefined,
        createdAt: String(r.created_at),
      }))
    );
  }

  if (socRows) {
    db.socialDrafts = mergeById(
      db.socialDrafts,
      socRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        platform: (r.platform as SocialDraft['platform']) || 'youtube',
        accountId: r.account_id ? String(r.account_id) : null,
        accountLabel: r.account_label ? String(r.account_label) : null,
        title: String(r.title),
        caption: String(r.caption || ''),
        hashtags: Array.isArray(r.hashtags) ? r.hashtags.map(String) : [],
        scheduledFor: r.scheduled_for ? String(r.scheduled_for) : null,
        status: (r.status as SocialDraft['status']) || 'awaiting_approval',
        createdAt: String(r.created_at),
      }))
    );
  }

  if (contactRows) {
    db.verifiedContacts = mergeById(
      db.verifiedContacts,
      contactRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        name: String(r.name),
        channel: (r.channel as VerifiedContact['channel']) || 'email',
        handle: String(r.handle),
        isVerified: Boolean(r.is_verified ?? true),
        createdAt: String(r.created_at),
      }))
    );
  }

  if (commRows) {
    db.communicationDrafts = mergeById(
      db.communicationDrafts,
      commRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        contactId: r.contact_id ? String(r.contact_id) : null,
        recipientName: String(r.recipient_name),
        recipientHandle: String(r.recipient_handle),
        channel: (r.channel as CommunicationDraft['channel']) || 'email',
        subject: String(r.subject || ''),
        body: String(r.body || ''),
        scheduledFor: r.scheduled_for ? String(r.scheduled_for) : null,
        status: (r.status as CommunicationDraft['status']) || 'awaiting_approval',
        createdAt: String(r.created_at),
      }))
    );
  }

  if (mediaRows) {
    db.mediaAssets = mergeById(
      db.mediaAssets,
      mediaRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        projectId: r.project_id ? String(r.project_id) : null,
        fileName: String(r.file_name),
        mimeType: String(r.mime_type),
        sizeBytes: Number(r.size_bytes || 0),
        folder: String(r.folder || 'root'),
        mediaKind: (r.media_kind as MediaAsset['mediaKind']) || 'other',
        storageBucket: r.storage_bucket ? String(r.storage_bucket) : undefined,
        storagePath: String(r.storage_path || ''),
        publicUrl: r.public_url ? String(r.public_url) : null,
        createdAt: String(r.created_at),
      }))
    );
  }

  if (notifRows) {
    db.notifications = mergeById(
      db.notifications,
      notifRows.map((r) => ({
        id: String(r.id),
        userId: uid,
        title: String(r.title),
        message: String(r.message),
        severity: (r.severity as NotificationItem['severity']) || 'info',
        isRead: Boolean(r.is_read),
        createdAt: String(r.created_at),
      }))
    );
  }

  saveDb();
  return remoteProfile;
}

export function recordAuditLog(
  userId: string,
  action: string,
  resourceType: string,
  resourceId: string | null,
  details: string
) {
  const db = getDb();
  const entry = {
    id: uuidv4(),
    userId,
    action,
    resourceType,
    resourceId,
    details,
    createdAt: new Date().toISOString(),
  };
  db.auditLogs.unshift(entry);
  if (db.auditLogs.length > 500) {
    db.auditLogs = db.auditLogs.slice(0, 500);
  }
  saveDb();
  queueSupabaseUpsert('audit_logs', userId, mapAuditLogRow(entry));
}

export function pushNotification(
  userId: string,
  title: string,
  message: string,
  severity: NotificationItem['severity'] = 'info'
) {
  const db = getDb();
  const prefs = db.preferences.find((p) => p.userId === userId);
  if (prefs && !prefs.notificationsEnabled) return;
  const item = {
    id: uuidv4(),
    userId,
    title,
    message,
    severity,
    isRead: false,
    createdAt: new Date().toISOString(),
  };
  db.notifications.unshift(item);
  if (db.notifications.length > 100) {
    db.notifications = db.notifications.slice(0, 100);
  }
  saveDb();
  queueSupabaseUpsert('notifications', userId, mapNotificationRow(item));
}
