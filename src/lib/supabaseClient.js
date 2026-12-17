import { createClient } from '@supabase/supabase-js';

const rawUrl = (process.env.REACT_APP_SUPABASE_URL || '').trim();
const rawAnonKey = (
  process.env.REACT_APP_SUPABASE_ANON_KEY ||
  process.env.REACT_APP_SUPABASE_PUBLISHABLE_KEY ||
  process.env.REACT_APP_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
  ''
).trim();

const isPlaceholder = (value) =>
  !value ||
  value.includes('your-project-ref') ||
  value.includes('your-supabase-');

export const supabaseUrl = rawUrl;
export const supabaseAnonKey = rawAnonKey;
export const isSupabaseConfigured = Boolean(
  !isPlaceholder(rawUrl) &&
    !isPlaceholder(rawAnonKey) &&
    /^https?:\/\//i.test(rawUrl)
);

export const supabaseConfigError = isSupabaseConfigured
  ? ''
  : 'Supabase authentication is not configured. Set REACT_APP_SUPABASE_URL and REACT_APP_SUPABASE_ANON_KEY in your .env file and restart the frontend server.';

export const supabase = isSupabaseConfigured
  ? createClient(rawUrl, rawAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    })
  : null;
