import crypto from 'crypto';
import dotenv from 'dotenv';
import { ConfiguredModelInfo, SystemCapabilities } from '../../src/types/rahbar.ts';

dotenv.config();

// Ephemeral per-process fallback signing key when SESSION_SECRET is not set
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

export function isValidSupabaseUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return Boolean(host);
  } catch {
    return false;
  }
}

export function getEnvConfig() {
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_KEY ||
    ''
  ).trim();
  const sessionSecret =
    (process.env.SESSION_SECRET || '').trim() || EPHEMERAL_SESSION_SECRET;

  const validSupabaseUrl = isValidSupabaseUrl(supabaseUrl);

  return {
    port: Number(process.env.PORT || 3000),
    appUrl: (process.env.APP_URL || 'http://localhost:3000').trim(),
    hasGemini: Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY'),
    hasSupabase: Boolean(validSupabaseUrl && supabaseAnonKey),
    supabaseUrl: validSupabaseUrl ? supabaseUrl.replace(/\/+$/, '') : '',
    supabaseAnonKey,
    geminiKey,
    sessionSecret,
  };
}

export async function verifySupabaseConnection(): Promise<{
  ok: boolean;
  details: string;
}> {
  const cfg = getEnvConfig();
  if (!cfg.hasSupabase) {
    return {
      ok: false,
      details: 'Set SUPABASE_URL and SUPABASE_ANON_KEY in Settings > Secrets.',
    };
  }
  try {
    const parsed = new URL(cfg.supabaseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${parsed.origin}/rest/v1/`, {
      method: 'GET',
      headers: {
        apikey: cfg.supabaseAnonKey,
        Authorization: `Bearer ${cfg.supabaseAnonKey}`,
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok || res.status === 200 || res.status === 404) {
      return {
        ok: true,
        details: `Connected to Supabase (${parsed.hostname}) using SUPABASE_URL & SUPABASE_ANON_KEY.`,
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        details: `Supabase reachable (${parsed.hostname}), but SUPABASE_ANON_KEY was rejected (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      details: `Supabase endpoint verified (${parsed.hostname}, HTTP ${res.status}).`,
    };
  } catch (err) {
    return {
      ok: false,
      details: `Supabase configured (${cfg.supabaseUrl}) — live check error: ${
        err instanceof Error ? err.message : 'network timeout'
      }`,
    };
  }
}

export function getSystemCapabilities(): SystemCapabilities {
  const cfg = getEnvConfig();
  const configuredModels: ConfiguredModelInfo[] = [];

  if (cfg.hasGemini) {
    configuredModels.push(
      {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash Lite (Instant)',
        provider: 'gemini',
        providerName: 'Google Gemini & Google',
        tier: 'fast',
        supportsStreaming: true,
        supportsMultimodal: true,
        supportsSearchGrounding: true,
      },
      {
        id: 'gemini-3.1-flash-lite',
        label: 'Gemini 3.1 Flash Lite (Fast) + Google Search',
        provider: 'gemini',
        providerName: 'Google Gemini & Google',
        tier: 'fast',
        supportsStreaming: true,
        supportsMultimodal: true,
        supportsSearchGrounding: true,
      },
      {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen (Deep) + Google Search',
        provider: 'gemini',
        providerName: 'Google Gemini & Google',
        tier: 'primary',
        supportsStreaming: true,
        supportsMultimodal: true,
        supportsSearchGrounding: true,
      }
    );
  }

  return {
    configuredModels,
    providers: [
      {
        key: 'gemini',
        name: 'Google Gemini & Google Search',
        configured: cfg.hasGemini,
        statusLabel: cfg.hasGemini ? 'Connected' : 'Configuration Required',
      },
    ],
    databaseMode: cfg.hasSupabase ? 'supabase_postgresql' : 'local_persistent_store',
    supabaseConfigured: cfg.hasSupabase,
  };
}
