-- =============================================================================
-- RAHBAR AI — Complete Low-KB Supabase Schema, Cascade Deletes & Media Storage
-- Paste & Run this ONCE in your Supabase Project -> SQL Editor -> New Query
-- Works with SUPABASE_URL + SUPABASE_ANON_KEY (and optional SERVICE_ROLE_KEY)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION public.rahbar_request_user_id()
RETURNS TEXT AS $$
DECLARE
  hdr JSONB;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RETURN auth.uid()::text;
  END IF;
  hdr := NULLIF(current_setting('request.headers', true), '')::jsonb;
  IF hdr IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN NULLIF(hdr->>'x-rahbar-user-id', '');
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION public.rahbar_request_user_email()
RETURNS TEXT AS $$
DECLARE
  hdr JSONB;
BEGIN
  hdr := NULLIF(current_setting('request.headers', true), '')::jsonb;
  IF hdr IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN NULLIF(lower(hdr->>'x-rahbar-user-email'), '');
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE;

-- 1. profiles (all user profile columns)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'owner',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  language TEXT NOT NULL DEFAULT 'en',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. user_preferences
CREATE TABLE IF NOT EXISTS public.user_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'dark',
  default_model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  require_approval_for_external BOOLEAN NOT NULL DEFAULT TRUE,
  memory_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sidebar_collapsed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. projects
CREATE TABLE IF NOT EXISTS public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  color TEXT NOT NULL DEFAULT '#3B82F6',
  system_context TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_projects_user_id ON public.projects(user_id);

-- 4. conversations (with compact rolling_summary for unlimited multi-day chat)
CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT 'New Conversation',
  model_id TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  memory_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  rolling_summary TEXT NOT NULL DEFAULT '',
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS rolling_summary TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_conversations_user_last ON public.conversations(user_id, last_message_at DESC);

-- 5. messages (deletes automatically when parent conversation is deleted)
CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  model_id TEXT,
  provider TEXT,
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS sources JSONB NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON public.messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_messages_user_id ON public.messages(user_id);

-- 6. agents
CREATE TABLE IF NOT EXISTS public.agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  specialty TEXT NOT NULL,
  description TEXT NOT NULL,
  system_instructions TEXT NOT NULL,
  allowed_tools TEXT[] NOT NULL DEFAULT '{}',
  preferred_model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  status TEXT NOT NULL DEFAULT 'idle',
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_agents_user_id ON public.agents(user_id);

-- 7. tasks
CREATE TABLE IF NOT EXISTS public.tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  agent_id UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  instruction TEXT NOT NULL,
  intent TEXT NOT NULL DEFAULT 'general',
  priority TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'created',
  plan_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  result_summary TEXT,
  verification_notes TEXT,
  error_message TEXT,
  requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tasks_user_created ON public.tasks(user_id, created_at DESC);

-- 8. agent_runs
CREATE TABLE IF NOT EXISTS public.agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL DEFAULT 'Master Agent',
  task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'running',
  input_prompt TEXT NOT NULL,
  output_summary TEXT,
  tool_calls JSONB NOT NULL DEFAULT '[]'::jsonb,
  model_used TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  tokens_used INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.agent_runs ADD COLUMN IF NOT EXISTS agent_name TEXT NOT NULL DEFAULT 'Master Agent';
CREATE INDEX IF NOT EXISTS idx_agent_runs_user_created ON public.agent_runs(user_id, created_at DESC);

-- 9. scheduled_tasks
CREATE TABLE IF NOT EXISTS public.scheduled_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  instruction TEXT NOT NULL,
  schedule_type TEXT NOT NULL,
  cron_expression TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  priority TEXT NOT NULL DEFAULT 'medium',
  is_paused BOOLEAN NOT NULL DEFAULT FALSE,
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_status TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_user_id ON public.scheduled_tasks(user_id);

-- 10. task_approvals
CREATE TABLE IF NOT EXISTS public.task_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  decision TEXT NOT NULL DEFAULT 'pending',
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_task_approvals_user_id ON public.task_approvals(user_id);

-- 11. connected_accounts (YouTube, Instagram, Custom accounts, etc.)
CREATE TABLE IF NOT EXISTS public.connected_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider_key TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_connected',
  account_label TEXT,
  handle TEXT,
  profile_url TEXT,
  connection_method TEXT,
  has_credentials BOOLEAN NOT NULL DEFAULT FALSE,
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  scopes TEXT[] NOT NULL DEFAULT '{}',
  details TEXT NOT NULL DEFAULT '',
  last_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.connected_accounts ADD COLUMN IF NOT EXISTS handle TEXT;
ALTER TABLE public.connected_accounts ADD COLUMN IF NOT EXISTS profile_url TEXT;
ALTER TABLE public.connected_accounts ADD COLUMN IF NOT EXISTS connection_method TEXT;
ALTER TABLE public.connected_accounts ADD COLUMN IF NOT EXISTS has_credentials BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.connected_accounts ADD COLUMN IF NOT EXISTS is_custom BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.connected_accounts ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.connected_accounts ADD COLUMN IF NOT EXISTS details TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_connected_accounts_user_id ON public.connected_accounts(user_id);

-- 12. memories
CREATE TABLE IF NOT EXISTS public.memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  category TEXT NOT NULL DEFAULT 'fact',
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_memories_user_id ON public.memories(user_id);

-- 13. research_sessions
CREATE TABLE IF NOT EXISTS public.research_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  query TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'web',
  analysis_markdown TEXT NOT NULL DEFAULT '',
  sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  citations TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  model_used TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_research_user_created ON public.research_sessions(user_id, created_at DESC);

-- 14. creative_jobs (stores ONLY compact URLs from Supabase Storage, zero base64!)
CREATE TABLE IF NOT EXISTS public.creative_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  modality TEXT NOT NULL,
  sub_type TEXT NOT NULL,
  aspect_ratio TEXT NOT NULL DEFAULT '1:1',
  prompt TEXT NOT NULL,
  generated_brief TEXT NOT NULL DEFAULT '',
  reference_images JSONB NOT NULL DEFAULT '[]'::jsonb,
  model_used TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  status TEXT NOT NULL DEFAULT 'configuration_required',
  provider_required TEXT NOT NULL DEFAULT '',
  output_url TEXT,
  storage_path TEXT,
  size_kb NUMERIC(10, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_creative_jobs_user_created ON public.creative_jobs(user_id, created_at DESC);

-- 15. social_drafts
CREATE TABLE IF NOT EXISTS public.social_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  account_id UUID,
  account_label TEXT,
  title TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  hashtags TEXT[] NOT NULL DEFAULT '{}',
  scheduled_for TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'awaiting_approval',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_social_drafts_user_id ON public.social_drafts(user_id);

-- 16. verified_contacts
CREATE TABLE IF NOT EXISTS public.verified_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  channel TEXT NOT NULL,
  handle TEXT NOT NULL,
  is_verified BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_verified_contacts_user_id ON public.verified_contacts(user_id);

-- 17. communication_drafts
CREATE TABLE IF NOT EXISTS public.communication_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES public.verified_contacts(id) ON DELETE SET NULL,
  recipient_name TEXT NOT NULL,
  recipient_handle TEXT NOT NULL,
  channel TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  scheduled_for TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'awaiting_approval',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_communication_drafts_user_id ON public.communication_drafts(user_id);

-- 18. media_assets (files & compressed images stored in Supabase Storage with public_url)
CREATE TABLE IF NOT EXISTS public.media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  folder TEXT NOT NULL DEFAULT 'root',
  media_kind TEXT NOT NULL,
  storage_bucket TEXT NOT NULL DEFAULT 'rahbar-media',
  storage_path TEXT NOT NULL,
  public_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.media_assets ADD COLUMN IF NOT EXISTS public_url TEXT;
CREATE INDEX IF NOT EXISTS idx_media_assets_user_id ON public.media_assets(user_id);

-- 19. notifications
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON public.notifications(user_id);

-- 20. api_usage
CREATE TABLE IF NOT EXISTS public.api_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(10, 6) NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'success',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_api_usage_user_created ON public.api_usage(user_id, created_at DESC);

-- 21. audit_logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  details TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON public.audit_logs(user_id, created_at DESC);

-- Enable Row Level Security on all 21 tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'profiles', 'user_preferences', 'projects', 'conversations', 'messages',
    'agents', 'tasks', 'agent_runs', 'scheduled_tasks', 'task_approvals',
    'connected_accounts', 'memories', 'research_sessions', 'creative_jobs',
    'social_drafts', 'verified_contacts', 'communication_drafts',
    'media_assets', 'notifications', 'api_usage', 'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rahbar_owner_access" ON public.%I;', tbl);
    IF tbl = 'profiles' THEN
      EXECUTE '
        CREATE POLICY "rahbar_owner_access" ON public.profiles
        FOR ALL USING (
          id::text = public.rahbar_request_user_id()
          OR lower(email) = public.rahbar_request_user_email()
        )
        WITH CHECK (
          id::text = public.rahbar_request_user_id()
          OR lower(email) = public.rahbar_request_user_email()
        );
      ';
    ELSE
      EXECUTE format('
        CREATE POLICY "rahbar_owner_access" ON public.%I
        FOR ALL
        USING (user_id::text = public.rahbar_request_user_id())
        WITH CHECK (user_id::text = public.rahbar_request_user_id());
      ', tbl);
    END IF;
    EXECUTE format('
      DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;
      CREATE TRIGGER trg_%I_updated_at
      BEFORE UPDATE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
    ', tbl, tbl, tbl, tbl);
  END LOOP;
END $$;

-- Supabase Storage Bucket for compressed Creative Studio assets & files (low KB URLs)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'rahbar-media',
  'rahbar-media',
  TRUE,
  10485760,
  ARRAY['image/webp','image/jpeg','image/png','image/gif','image/svg+xml','video/mp4','video/webm','audio/mpeg','audio/wav','application/pdf','text/plain','text/markdown','application/json']
)
ON CONFLICT (id) DO UPDATE SET public = TRUE;

DROP POLICY IF EXISTS "rahbar_media_public_read" ON storage.objects;
CREATE POLICY "rahbar_media_public_read" ON storage.objects
  FOR SELECT USING (bucket_id = 'rahbar-media');

DROP POLICY IF EXISTS "rahbar_media_user_insert" ON storage.objects;
CREATE POLICY "rahbar_media_user_insert" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'rahbar-media'
    AND (storage.foldername(name))[1] = public.rahbar_request_user_id()
  );

DROP POLICY IF EXISTS "rahbar_media_user_update" ON storage.objects;
CREATE POLICY "rahbar_media_user_update" ON storage.objects
  FOR UPDATE USING (
    bucket_id = 'rahbar-media'
    AND (storage.foldername(name))[1] = public.rahbar_request_user_id()
  );

DROP POLICY IF EXISTS "rahbar_media_user_delete" ON storage.objects;
CREATE POLICY "rahbar_media_user_delete" ON storage.objects
  FOR DELETE USING (
    bucket_id = 'rahbar-media'
    AND (storage.foldername(name))[1] = public.rahbar_request_user_id()
  );
