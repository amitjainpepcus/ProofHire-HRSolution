const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidEmail(email) {
  if (typeof email !== 'string') return false;
  return EMAIL_REGEX.test(email.trim());
}

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Please enter a password.';
  }
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  return '';
}

export function formatDisplayNameFromEmail(email) {
  const localPart = String(email || '').trim().split('@')[0] || '';
  const cleaned = localPart.split('+')[0];
  const parts = cleaned
    .split(/[._-]+/)
    .map((p) => p.replace(/[^a-zA-Z0-9]/g, ''))
    .filter(Boolean);

  if (parts.length === 0) return 'Recruiter';
  return parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

export function getInitials(name) {
  const words = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'U';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

export function buildAuthUser(supabaseUser) {
  if (!supabaseUser) return null;
  const email = (supabaseUser.email || '').trim();
  const metadata = supabaseUser.user_metadata || {};
  const rawName = (metadata.full_name || metadata.name || '').trim();
  const displayName = rawName || formatDisplayNameFromEmail(email);

  return {
    id: supabaseUser.id,
    email,
    displayName,
    initials: getInitials(displayName || email),
    emailConfirmedAt: supabaseUser.email_confirmed_at || null
  };
}
