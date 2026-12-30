// Points hosted Supabase Auth at the production site through the Management API.
// Usage: SUPABASE_ACCESS_TOKEN=sbp_... npm run supabase:auth-config [-- --dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE_URL = 'https://nexus-ai-navy-xi.vercel.app';
const REQUIRED = [`${SITE_URL}/auth/callback`, `${SITE_URL}/**`];
const DEFAULT_REF = 'tlzfucupzqtihszptunx';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fromEnvFiles(name) {
  for (const file of ['.env.local', '.env']) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) continue;
    const match = fs.readFileSync(full, 'utf8').match(new RegExp(`^\\s*${name}\\s*=\\s*(.*)$`, 'm'));
    const value = match?.[1].trim().replace(/^["']|["']$/g, '');
    if (value) return value;
  }
  return '';
}
const env = (name) => process.env[name]?.trim() || fromEnvFiles(name);

const ref = env('SUPABASE_PROJECT_REF') || env('SUPABASE_PROJECT_ID')
  || (env('NEXT_PUBLIC_SUPABASE_URL') || env('SUPABASE_URL')).match(/^https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1]
  || DEFAULT_REF;
if (!/^[a-z0-9]{20}$/.test(ref)) {
  console.error(`Invalid Supabase project ref: ${ref}`);
  process.exit(1);
}
const endpoint = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
const token = env('SUPABASE_ACCESS_TOKEN');

if (!token) {
  const body = JSON.stringify({ site_url: SITE_URL, uri_allow_list: REQUIRED.join(',') });
  console.error(`SUPABASE_ACCESS_TOKEN is not set. Project ref: ${ref}
Create a token at https://supabase.com/dashboard/account/tokens, then run one of:

  SUPABASE_ACCESS_TOKEN=<token> npm run supabase:auth-config

  curl -X PATCH "${endpoint}" \\
    -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \\
    -H "Content-Type: application/json" \\
    -d '${body}'

Or edit the same values at https://supabase.com/dashboard/project/${ref}/auth/url-configuration`);
  process.exit(1);
}

async function api(method, body) {
  const res = await fetch(endpoint, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON error */ }
  if (!res.ok || !data) throw new Error(`${method} ${endpoint} failed (${res.status}): ${data?.message || text.slice(0, 300)}`);
  return data;
}

const isLocal = (entry) => /(^|\/\/)(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(entry);

try {
  // Only these two fields are printed; the full response can hold provider secrets.
  const current = await api('GET');
  const existing = String(current.uri_allow_list ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const next = { site_url: SITE_URL, uri_allow_list: [...new Set([...existing.filter((e) => !isLocal(e)), ...REQUIRED])].join(',') };
  console.log(`Project ${ref}\n  before: site_url=${current.site_url} uri_allow_list=${current.uri_allow_list || '(empty)'}`);
  if (process.argv.includes('--dry-run')) {
    console.log(`  dry run: site_url=${next.site_url} uri_allow_list=${next.uri_allow_list}`);
  } else {
    const saved = await api('PATCH', next);
    if (saved.site_url !== SITE_URL) throw new Error(`Supabase kept site_url=${saved.site_url}`);
    console.log(`  after:  site_url=${saved.site_url} uri_allow_list=${saved.uri_allow_list}`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
