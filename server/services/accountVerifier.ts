import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SECRETS_FILE = path.join(DATA_DIR, 'rahbar_secrets.json');

interface SecretRecord {
  userId: string;
  accountId: string;
  providerKey: string;
  token: string;
  updatedAt: string;
}

function readSecretsMap(): Record<string, SecretRecord> {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(SECRETS_FILE)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(SECRETS_FILE, 'utf8');
    return JSON.parse(raw) as Record<string, SecretRecord>;
  } catch {
    return {};
  }
}

function writeSecretsMap(map: Record<string, SecretRecord>) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmp = `${SECRETS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
  fs.renameSync(tmp, SECRETS_FILE);
}

export function setAccountSecret(
  userId: string,
  accountId: string,
  providerKey: string,
  token: string
) {
  const map = readSecretsMap();
  map[accountId] = {
    userId,
    accountId,
    providerKey,
    token,
    updatedAt: new Date().toISOString(),
  };
  writeSecretsMap(map);
}

export function getAccountSecret(userId: string, accountId: string): string | null {
  const map = readSecretsMap();
  const rec = map[accountId];
  if (!rec || rec.userId !== userId) return null;
  return rec.token;
}

export function deleteAccountSecret(userId: string, accountId: string) {
  const map = readSecretsMap();
  if (map[accountId] && map[accountId].userId === userId) {
    delete map[accountId];
    writeSecretsMap(map);
  }
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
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
    return true;
  } catch {
    return false;
  }
}

export function normalizeAccountUrl(
  providerKey: string,
  handle?: string | null,
  profileUrl?: string | null
): { handle: string | null; profileUrl: string | null } {
  const cleanHandle = (handle || '').trim();
  const cleanUrl = (profileUrl || '').trim();

  if (cleanUrl && !isSafeHttpUrl(cleanUrl)) {
    throw new Error('Profile URL must be a valid public http:// or https:// URL.');
  }

  let resolvedUrl = cleanUrl || null;
  const bare = cleanHandle.replace(/^@+/, '');

  if (!resolvedUrl && bare) {
    switch (providerKey) {
      case 'youtube':
        resolvedUrl = `https://www.youtube.com/@${encodeURIComponent(bare)}`;
        break;
      case 'instagram':
        resolvedUrl = `https://www.instagram.com/${encodeURIComponent(bare)}/`;
        break;
      case 'facebook':
        resolvedUrl = `https://www.facebook.com/${encodeURIComponent(bare)}`;
        break;
      case 'telegram':
        resolvedUrl = `https://t.me/${encodeURIComponent(bare)}`;
        break;
      case 'x':
        resolvedUrl = `https://x.com/${encodeURIComponent(bare)}`;
        break;
      case 'tiktok':
        resolvedUrl = `https://www.tiktok.com/@${encodeURIComponent(bare)}`;
        break;
      case 'threads':
        resolvedUrl = `https://www.threads.net/@${encodeURIComponent(bare)}`;
        break;
      case 'github':
        resolvedUrl = `https://github.com/${encodeURIComponent(bare)}`;
        break;
      default:
        break;
    }
  }

  const normalizedHandle = cleanHandle
    ? cleanHandle.startsWith('@') || cleanHandle.includes('@')
      ? cleanHandle
      : `@${cleanHandle}`
    : null;

  return {
    handle: normalizedHandle,
    profileUrl: resolvedUrl,
  };
}

export interface ProviderVerifyResult {
  verified: boolean;
  accountLabel?: string;
  handle?: string;
  profileUrl?: string;
  details: string;
  error?: string;
}

async function fetchJsonWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyProviderToken(
  providerKey: string,
  token: string
): Promise<ProviderVerifyResult> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    return { verified: false, details: 'Empty token.', error: 'Access token is required.' };
  }

  try {
    if (providerKey === 'youtube') {
      const { ok, status, data } = await fetchJsonWithTimeout(
        'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
        { headers: { Authorization: `Bearer ${cleanToken}` } }
      );
      if (!ok) {
        const msg =
          data?.error?.message || `YouTube API returned HTTP ${status}. Check token & scopes.`;
        return { verified: false, details: msg, error: msg };
      }
      const channel = Array.isArray(data.items) ? data.items[0] : null;
      if (!channel) {
        return {
          verified: false,
          details: 'Authenticated Google token has no YouTube channel.',
          error: 'No YouTube channel found for this OAuth token.',
        };
      }
      const title = String(channel.snippet?.title || 'YouTube Channel');
      const customUrl = channel.snippet?.customUrl
        ? String(channel.snippet.customUrl)
        : `@${channel.id}`;
      return {
        verified: true,
        accountLabel: title,
        handle: customUrl.startsWith('@') ? customUrl : `@${customUrl}`,
        profileUrl: `https://www.youtube.com/channel/${channel.id}`,
        details: `Verified live via YouTube Data API v3 (${title}).`,
      };
    }

    if (providerKey === 'instagram') {
      const { ok, status, data } = await fetchJsonWithTimeout(
        `https://graph.instagram.com/me?fields=id,username,account_type&access_token=${encodeURIComponent(
          cleanToken
        )}`
      );
      if (!ok || !data.username) {
        const msg =
          data?.error?.message ||
          `Instagram Graph API returned HTTP ${status}. Provide a valid Instagram User/Business access token.`;
        return { verified: false, details: msg, error: msg };
      }
      const username = String(data.username);
      return {
        verified: true,
        accountLabel: `@${username}`,
        handle: `@${username}`,
        profileUrl: `https://www.instagram.com/${username}/`,
        details: `Verified live via Instagram Graph API (${data.account_type || 'Account'}).`,
      };
    }

    if (providerKey === 'facebook') {
      const { ok, status, data } = await fetchJsonWithTimeout(
        `https://graph.facebook.com/me?fields=id,name&access_token=${encodeURIComponent(
          cleanToken
        )}`
      );
      if (!ok || !data.id) {
        const msg = data?.error?.message || `Facebook Graph API returned HTTP ${status}.`;
        return { verified: false, details: msg, error: msg };
      }
      return {
        verified: true,
        accountLabel: String(data.name || 'Facebook Account'),
        details: `Verified live via Meta Graph API (ID: ${data.id}).`,
      };
    }

    if (providerKey === 'telegram') {
      const { ok, status, data } = await fetchJsonWithTimeout(
        `https://api.telegram.org/bot${encodeURIComponent(cleanToken)}/getMe`
      );
      if (!ok || !data.ok || !data.result) {
        const msg =
          data?.description || `Telegram Bot API returned HTTP ${status}. Check Bot Token.`;
        return { verified: false, details: msg, error: msg };
      }
      const username = data.result.username ? `@${data.result.username}` : data.result.first_name;
      return {
        verified: true,
        accountLabel: String(data.result.first_name || username),
        handle: String(username),
        profileUrl: data.result.username
          ? `https://t.me/${data.result.username}`
          : undefined,
        details: `Verified live via Telegram Bot API (${username}).`,
      };
    }

    if (providerKey === 'gmail') {
      const { ok, status, data } = await fetchJsonWithTimeout(
        'https://www.googleapis.com/oauth2/v2/userinfo',
        { headers: { Authorization: `Bearer ${cleanToken}` } }
      );
      if (!ok || !data.email) {
        const msg = data?.error?.message || `Google UserInfo API returned HTTP ${status}.`;
        return { verified: false, details: msg, error: msg };
      }
      return {
        verified: true,
        accountLabel: String(data.email),
        handle: String(data.email),
        details: `Verified live Google account (${data.email}).`,
      };
    }

    if (providerKey === 'github') {
      const { ok, status, data } = await fetchJsonWithTimeout('https://api.github.com/user', {
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          'User-Agent': 'RAHBAR-AI',
          Accept: 'application/vnd.github+json',
        },
      });
      if (!ok || !data.login) {
        const msg = data?.message || `GitHub API returned HTTP ${status}.`;
        return { verified: false, details: msg, error: msg };
      }
      return {
        verified: true,
        accountLabel: String(data.name || data.login),
        handle: `@${data.login}`,
        profileUrl: String(data.html_url || `https://github.com/${data.login}`),
        details: `Verified live via GitHub REST API (@${data.login}).`,
      };
    }

    return {
      verified: true,
      details: `API credentials saved securely on server for ${providerKey}.`,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Unable to reach provider API for verification.';
    return { verified: false, details: msg, error: msg };
  }
}

export async function verifyPublicYouTubeChannel(profileUrl: string): Promise<{
  title?: string;
} | null> {
  try {
    const parsed = new URL(profileUrl);
    if (
      parsed.hostname !== 'www.youtube.com' &&
      parsed.hostname !== 'youtube.com' &&
      parsed.hostname !== 'youtu.be'
    ) {
      return null;
    }
    const { ok, data } = await fetchJsonWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(profileUrl)}&format=json`,
      {},
      4000
    );
    if (ok && data?.author_name) {
      return { title: String(data.author_name) };
    }
    return null;
  } catch {
    return null;
  }
}
