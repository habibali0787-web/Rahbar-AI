import {
  AgentConfig,
  AgentRun,
  ApiUsageRecord,
  AuditLogEntry,
  ChatMessage,
  CommunicationDraft,
  ConfiguredModelInfo,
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
  SystemCapabilities,
  TaskApproval,
  TaskItem,
  TaskPriority,
  UserPreferences,
  UserProfile,
  VerifiedContact,
} from '../types/rahbar';

let memoryToken: string | null = null;
const unauthorizedListeners = new Set<() => void>();

export function getAuthToken(): string | null {
  return memoryToken;
}

export function setAuthToken(token: string | null) {
  memoryToken = token;
}

export function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getAuthToken();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

export function notifyUnauthorized() {
  setAuthToken(null);
  unauthorizedListeners.forEach((cb) => cb());
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
      ...(options.headers || {}),
    },
  });

  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const data = isJson ? await res.json() : { error: await res.text() };

  if (!res.ok) {
    if (res.status === 401 && !url.includes('/auth/login')) {
      notifyUnauthorized();
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  if (!isJson) {
    throw new Error('Unexpected non-JSON response from server.');
  }
  return data as T;
}

export const api = {
  // Auth & Session
  login: async (email: string, fullName?: string) => {
    const data = await request<{
      profile: UserProfile;
      preferences: UserPreferences;
      token: string;
      capabilities: SystemCapabilities;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, fullName }),
    });
    if (data.token) setAuthToken(data.token);
    return data;
  },

  logout: async () => {
    try {
      return await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      setAuthToken(null);
    }
  },

  getSession: async () => {
    const data = await request<{
      profile: UserProfile;
      preferences: UserPreferences;
      token?: string;
      capabilities: SystemCapabilities;
    }>('/api/auth/session');
    if (data.token) setAuthToken(data.token);
    return data;
  },

  updateProfile: (payload: Partial<Pick<UserProfile, 'fullName' | 'timezone' | 'language'>>) =>
    request<{ profile: UserProfile }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updatePreferences: (payload: Partial<UserPreferences>) =>
    request<{ preferences: UserPreferences }>('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Chat
  getModels: () => request<{ models: ConfiguredModelInfo[] }>('/api/chat/models'),

  getConversations: (params?: { projectId?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.q) qs.set('q', params.q);
    return request<{ conversations: Conversation[] }>(
      `/api/chat/conversations${qs.toString() ? `?${qs.toString()}` : ''}`
    );
  },

  createConversation: (payload: {
    title?: string;
    projectId?: string | null;
    modelId?: string;
  }) =>
    request<{ conversation: Conversation }>('/api/chat/conversations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getConversationDetail: (id: string) =>
    request<{ conversation: Conversation; messages: ChatMessage[] }>(
      `/api/chat/conversations/${id}`
    ),

  updateConversation: (
    id: string,
    payload: Partial<Pick<Conversation, 'title' | 'projectId' | 'modelId' | 'memoryEnabled'>>
  ) =>
    request<{ conversation: Conversation }>(`/api/chat/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteConversation: (id: string) =>
    request<{ ok: boolean }>(`/api/chat/conversations/${id}`, {
      method: 'DELETE',
    }),

  deleteChatMessage: (conversationId: string, messageId: string) =>
    request<{ ok: boolean }>(
      `/api/chat/conversations/${conversationId}/messages/${messageId}`,
      { method: 'DELETE' }
    ),

  // Agents & Master Orchestrator
  getAgents: () =>
    request<{
      agents: AgentConfig[];
      runs: AgentRun[];
      tools: Array<{ name: string; description: string; sensitive: boolean }>;
    }>('/api/agents'),

  updateAgent: (
    id: string,
    payload: Partial<Pick<AgentConfig, 'systemInstructions' | 'preferredModel' | 'isEnabled'>>
  ) =>
    request<{ agent: AgentConfig }>(`/api/agents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  orchestrate: (payload: {
    instruction: string;
    projectId?: string | null;
    agentSlug?: string;
    priority?: TaskPriority;
  }) =>
    request<{ task: TaskItem; run: AgentRun }>('/api/agents/orchestrate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Tasks & Automation
  getTasksOverview: () =>
    request<{
      tasks: TaskItem[];
      scheduledTasks: ScheduledTask[];
      approvals: TaskApproval[];
    }>('/api/tasks'),

  createTask: (payload: {
    title: string;
    instruction: string;
    projectId?: string | null;
    priority?: TaskPriority;
    runImmediately?: boolean;
  }) =>
    request<{ task: TaskItem; run?: AgentRun }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  approveTask: (id: string) =>
    request<{ task: TaskItem }>(`/api/tasks/${id}/approve`, { method: 'POST' }),

  rejectTask: (id: string) =>
    request<{ task: TaskItem }>(`/api/tasks/${id}/reject`, { method: 'POST' }),

  cancelTask: (id: string) =>
    request<{ task: TaskItem }>(`/api/tasks/${id}/cancel`, { method: 'POST' }),

  retryTask: (id: string) =>
    request<{ task: TaskItem; run: AgentRun }>(`/api/tasks/${id}/retry`, { method: 'POST' }),

  deleteTask: (id: string) =>
    request<{ ok: boolean }>(`/api/tasks/${id}`, { method: 'DELETE' }),

  createScheduledTask: (payload: {
    title: string;
    instruction: string;
    projectId?: string | null;
    scheduleType: ScheduledTask['scheduleType'];
    cronExpression?: string | null;
    timezone: string;
    priority: TaskPriority;
  }) =>
    request<{ scheduledTask: ScheduledTask }>('/api/tasks/scheduled', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleScheduledTask: (id: string) =>
    request<{ scheduledTask: ScheduledTask }>(`/api/tasks/scheduled/${id}/toggle`, {
      method: 'PATCH',
    }),

  deleteScheduledTask: (id: string) =>
    request<{ ok: boolean }>(`/api/tasks/scheduled/${id}`, { method: 'DELETE' }),

  // Projects
  getProjects: () => request<{ projects: Project[] }>('/api/workspace/projects'),

  createProject: (payload: {
    name: string;
    description?: string;
    color?: string;
    systemContext?: string;
  }) =>
    request<{ project: Project }>('/api/workspace/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteProject: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/projects/${id}`, { method: 'DELETE' }),

  // Files
  getFiles: (params?: { q?: string; folder?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.folder) qs.set('folder', params.folder);
    return request<{ files: MediaAsset[] }>(
      `/api/workspace/files${qs.toString() ? `?${qs.toString()}` : ''}`
    );
  },

  uploadFile: (payload: {
    fileName: string;
    mimeType: string;
    base64Data: string;
    folder?: string;
    projectId?: string | null;
  }) =>
    request<{ file: MediaAsset }>('/api/workspace/files/upload', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteFile: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/files/${id}`, { method: 'DELETE' }),

  // Research
  getResearchSessions: () =>
    request<{ sessions: ResearchSession[] }>('/api/workspace/research'),

  runResearch: (payload: {
    query: string;
    mode: ResearchSession['mode'];
    projectId?: string | null;
  }) =>
    request<{ session: ResearchSession }>('/api/workspace/research', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateResearchNotes: (id: string, notes: string) =>
    request<{ session: ResearchSession }>(`/api/workspace/research/${id}/notes`, {
      method: 'PATCH',
      body: JSON.stringify({ notes }),
    }),

  deleteResearchSession: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/research/${id}`, { method: 'DELETE' }),

  // Creative Studio
  getCreativeJobs: () => request<{ jobs: CreativeJob[] }>('/api/workspace/creative'),

  createCreativeJob: (payload: {
    modality: 'image' | 'video' | 'audio';
    subType: string;
    aspectRatio?: '1:1' | '9:16' | '16:9' | '3:4' | '4:3';
    prompt: string;
    referenceImages?: Array<{
      assetId?: string;
      fileName: string;
      mimeType: string;
      roleLabel: string;
      base64Data?: string;
    }>;
  }) =>
    request<{ job: CreativeJob }>('/api/workspace/creative', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteCreativeJob: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/creative/${id}`, { method: 'DELETE' }),

  // Social Media
  getSocialDrafts: () => request<{ drafts: SocialDraft[] }>('/api/workspace/social'),

  generateSocialDraft: (payload: {
    platform: SocialDraft['platform'];
    accountId?: string | null;
    topic: string;
    scheduledFor?: string | null;
  }) =>
    request<{ draft: SocialDraft }>('/api/workspace/social/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  publishSocialDraft: (id: string) =>
    request<{ draft: SocialDraft }>(`/api/workspace/social/${id}/publish`, {
      method: 'POST',
    }),

  deleteSocialDraft: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/social/${id}`, { method: 'DELETE' }),

  // Communication
  getCommunication: () =>
    request<{ contacts: VerifiedContact[]; drafts: CommunicationDraft[] }>(
      '/api/workspace/communication'
    ),

  addVerifiedContact: (payload: {
    name: string;
    channel: 'email' | 'whatsapp' | 'telegram';
    handle: string;
  }) =>
    request<{ contact: VerifiedContact }>('/api/workspace/communication/contacts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteContact: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/communication/contacts/${id}`, {
      method: 'DELETE',
    }),

  createCommDraft: (payload: {
    contactId: string;
    subject?: string;
    promptOrBody: string;
    generateWithAi: boolean;
    scheduledFor?: string | null;
  }) =>
    request<{ draft: CommunicationDraft }>('/api/workspace/communication/drafts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  sendCommDraft: (id: string) =>
    request<{ draft: CommunicationDraft }>(
      `/api/workspace/communication/drafts/${id}/send`,
      { method: 'POST' }
    ),

  deleteCommDraft: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/communication/drafts/${id}`, {
      method: 'DELETE',
    }),

  // Memory, Notifications, Connected Apps, Analytics
  getMemories: () => request<{ memories: MemoryItem[] }>('/api/workspace/memory'),

  addMemory: (payload: {
    category: MemoryItem['category'];
    content: string;
    projectId?: string | null;
  }) =>
    request<{ memory: MemoryItem }>('/api/workspace/memory', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteMemory: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/memory/${id}`, { method: 'DELETE' }),

  getNotifications: () =>
    request<{ notifications: NotificationItem[] }>('/api/workspace/notifications'),

  markNotificationsRead: () =>
    request<{ ok: boolean }>('/api/workspace/notifications/read-all', { method: 'POST' }),

  getConnectedApps: () =>
    request<{ accounts: ConnectedAccount[] }>('/api/workspace/connected-apps'),

  addConnectedAccount: (payload: {
    providerKey: string;
    customProviderName?: string;
    category?: 'social' | 'communication' | 'productivity';
    accountLabel: string;
    handle?: string;
    profileUrl?: string;
    accessToken?: string;
  }) =>
    request<{ account: ConnectedAccount }>('/api/workspace/connected-apps', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  connectAccountToken: (id: string, accessToken: string) =>
    request<{ account: ConnectedAccount }>(
      `/api/workspace/connected-apps/${id}/connect-token`,
      {
        method: 'POST',
        body: JSON.stringify({ accessToken }),
      }
    ),

  verifyConnectedAccount: (id: string) =>
    request<{ account: ConnectedAccount }>(
      `/api/workspace/connected-apps/${id}/verify`,
      { method: 'POST' }
    ),

  updateConnectedAccount: (
    id: string,
    payload: {
      accountLabel?: string;
      handle?: string;
      profileUrl?: string;
      isPrimary?: boolean;
    }
  ) =>
    request<{ account: ConnectedAccount }>(`/api/workspace/connected-apps/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  removeConnectedAccount: (id: string) =>
    request<{ ok: boolean }>(`/api/workspace/connected-apps/${id}`, {
      method: 'DELETE',
    }),

  getAnalytics: () =>
    request<{ usage: ApiUsageRecord[]; auditLogs: AuditLogEntry[] }>(
      '/api/workspace/analytics'
    ),

  getSupabaseStatus: () =>
    request<{
      status: {
        configured: boolean;
        tablesReady: boolean;
        bucketReady: boolean;
        lastError: string | null;
        lastSyncAt: string | null;
        host: string | null;
      };
    }>('/api/workspace/supabase/status'),

  getSupabaseSql: () => request<{ sql: string }>('/api/workspace/supabase/sql'),

  syncSupabaseWorkspace: () =>
    request<{
      status: {
        configured: boolean;
        tablesReady: boolean;
        bucketReady: boolean;
        lastError: string | null;
        lastSyncAt: string | null;
        host: string | null;
      };
      syncedAt: string;
    }>('/api/workspace/supabase/sync', { method: 'POST' }),

  exportWorkspaceData: () => request<Record<string, unknown>>('/api/workspace/data/export'),
};

export async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

export async function compressImageForUpload(
  file: File,
  maxDimension = 1080,
  quality = 0.78
): Promise<{
  base64Data: string;
  mimeType: string;
  fileName: string;
  sizeKb: number;
}> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') {
    const base64Data = await fileToBase64(file);
    return {
      base64Data,
      mimeType: file.type || 'application/octet-stream',
      fileName: file.name,
      sizeKb: Math.max(1, Math.round(file.size / 1024)),
    };
  }

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          const scale = Math.min(maxDimension / width, maxDimension / height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Canvas unavailable');
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outMime = 'image/webp';
        let dataUrl = canvas.toDataURL(outMime, quality);
        let finalMime = outMime;
        if (!dataUrl.startsWith('data:image/webp')) {
          finalMime = 'image/jpeg';
          dataUrl = canvas.toDataURL(finalMime, quality);
        }
        const base64Len = dataUrl.split(',')[1]?.length || 0;
        const approxBytes = Math.round((base64Len * 3) / 4);
        const baseName = file.name.replace(/\.[^.]+$/, '');
        const ext = finalMime === 'image/webp' ? 'webp' : 'jpg';
        URL.revokeObjectURL(objectUrl);
        resolve({
          base64Data: dataUrl,
          mimeType: finalMime,
          fileName: `${baseName}.${ext}`,
          sizeKb: Math.max(1, Math.round(approxBytes / 1024)),
        });
      } catch {
        URL.revokeObjectURL(objectUrl);
        fileToBase64(file).then((base64Data) =>
          resolve({
            base64Data,
            mimeType: file.type,
            fileName: file.name,
            sizeKb: Math.max(1, Math.round(file.size / 1024)),
          })
        );
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      fileToBase64(file).then((base64Data) =>
        resolve({
          base64Data,
          mimeType: file.type,
          fileName: file.name,
          sizeKb: Math.max(1, Math.round(file.size / 1024)),
        })
      );
    };
    img.src = objectUrl;
  });
}
