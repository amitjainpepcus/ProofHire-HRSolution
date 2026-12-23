import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  supabase,
  isSupabaseConfigured,
  supabaseConfigError
} from '../lib/supabaseClient';
import { buildAuthUser } from '../utils/auth';
import {
  ROLES,
  ROLE_PERMISSIONS,
  getRoleLabel,
  hasPermission as checkPermission,
  hasAnyPermission as checkAnyPermission
} from '../utils/permissions';
import { getAuthMe, setAuthTokenProvider, setUnauthorizedHandler } from '../services/api';

const AuthContext = createContext(null);

function readUrlAuthError() {
  try {
    const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
    const searchParams = new URLSearchParams(window.location.search || '');
    return (
      hashParams.get('error_description') ||
      searchParams.get('error_description') ||
      hashParams.get('error') ||
      searchParams.get('error') ||
      ''
    );
  } catch (e) {
    return '';
  }
}

function isRecoveryInUrl() {
  try {
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    return hash.includes('type=recovery') || search.includes('type=recovery');
  } catch (e) {
    return false;
  }
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const sessionRef = useRef(null);
  sessionRef.current = session;

  const [backendProfile, setBackendProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [accountDeactivated, setAccountDeactivated] = useState(false);
  const [deactivationError, setDeactivationError] = useState('');

  const [loading, setLoading] = useState(true);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(() => isRecoveryInUrl());
  const [urlAuthError, setUrlAuthError] = useState(() => readUrlAuthError());

  const backendProfileRef = useRef(null);
  backendProfileRef.current = backendProfile;
  const refreshPromiseRef = useRef(null);
  const refreshCooldownUntilRef = useRef(0);
  const syncPromiseRef = useRef({ token: null, promise: null });

  const syncBackendProfile = useCallback(async (activeSession, { skipAuthRetry = false } = {}) => {
    const token = activeSession?.access_token;
    if (!token) {
      setBackendProfile(null);
      setAccountDeactivated(false);
      setDeactivationError('');
      setProfileLoading(false);
      return null;
    }

    if (syncPromiseRef.current.token === token && syncPromiseRef.current.promise) {
      return syncPromiseRef.current.promise;
    }

    const sameUserLoaded =
      Boolean(backendProfileRef.current) &&
      (!activeSession?.user?.id || backendProfileRef.current?.id === activeSession.user.id);
    if (!sameUserLoaded) {
      setProfileLoading(true);
    }
    setProfileError('');

    const runSync = (async () => {
      try {
        const me = await getAuthMe(token, { _skipAuthRetry: skipAuthRetry });
        if (me && me.role) {
          setBackendProfile(me);
          setAccountDeactivated(me.is_active === false);
          setDeactivationError(me.is_active === false ? 'Your account has been deactivated. Contact a Super Admin.' : '');
          return me;
        }
        if (!sameUserLoaded) {
          setBackendProfile(null);
          setProfileError('Backend did not return role information.');
        }
        return null;
      } catch (err) {
        if (err?.status === 403) {
          setBackendProfile(null);
          setAccountDeactivated(true);
          setDeactivationError(err.message || 'Your account has been deactivated. Contact a Super Admin.');
        } else {
          setProfileError(err?.message || 'Unable to verify role with backend API.');
        }
        return null;
      } finally {
        setProfileLoading(false);
        if (syncPromiseRef.current.token === token) {
          syncPromiseRef.current = { token: null, promise: null };
        }
      }
    })();

    syncPromiseRef.current = { token, promise: runSync };
    return runSync;
  }, []);

  const ensureFreshAccessToken = useCallback(async (failedToken = null) => {
    if (!supabase) return null;

    if (
      sessionRef.current?.access_token &&
      failedToken &&
      sessionRef.current.access_token !== failedToken
    ) {
      return sessionRef.current.access_token;
    }

    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }

    if (Date.now() < refreshCooldownUntilRef.current) {
      return null;
    }

    const refreshWork = (async () => {
      try {
        const { data: existingData } = await supabase.auth.getSession();
        const existingSession = existingData?.session || null;
        if (
          existingSession?.access_token &&
          failedToken &&
          existingSession.access_token !== failedToken &&
          (!existingSession.expires_at || Number(existingSession.expires_at) * 1000 > Date.now() + 5000)
        ) {
          sessionRef.current = existingSession;
          setSession(existingSession);
          refreshCooldownUntilRef.current = 0;
          return existingSession.access_token;
        }

        const { data, error } = await supabase.auth.refreshSession();
        if (!error && data?.session?.access_token) {
          sessionRef.current = data.session;
          setSession(data.session);
          refreshCooldownUntilRef.current = 0;
          return data.session.access_token;
        }

        const { data: retryData } = await supabase.auth.getSession();
        const retrySession = retryData?.session || null;
        if (
          retrySession?.access_token &&
          (!failedToken || retrySession.access_token !== failedToken) &&
          (!retrySession.expires_at || Number(retrySession.expires_at) * 1000 > Date.now() + 5000)
        ) {
          sessionRef.current = retrySession;
          setSession(retrySession);
          refreshCooldownUntilRef.current = 0;
          return retrySession.access_token;
        }

        refreshCooldownUntilRef.current = Date.now() + 5000;
        await supabase.auth.signOut().catch(() => { });
        sessionRef.current = null;
        setSession(null);
        setBackendProfile(null);
        return null;
      } catch (e) {
        refreshCooldownUntilRef.current = Date.now() + 5000;
        return null;
      } finally {
        refreshPromiseRef.current = null;
      }
    })();

    refreshPromiseRef.current = refreshWork;
    return refreshWork;
  }, []);

  useEffect(() => {
    let mounted = true;

    if (!isSupabaseConfigured || !supabase) {
      setLoading(false);
      return undefined;
    }

    const initSession = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!mounted) return;
        let nextSession = !error ? data?.session || null : null;
        if (
          nextSession?.expires_at &&
          Number(nextSession.expires_at) * 1000 <= Date.now() + 30000
        ) {
          const freshToken = await ensureFreshAccessToken(nextSession.access_token);
          if (!mounted) return;
          nextSession = freshToken ? sessionRef.current : null;
        }
        sessionRef.current = nextSession;
        setSession(nextSession);
        if (nextSession) {
          await syncBackendProfile(nextSession);
        }
      } finally {
        if (mounted) setLoading(false);
      }
    };

    initSession();

    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      sessionRef.current = nextSession || null;
      setSession(nextSession || null);
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      } else if (event === 'SIGNED_OUT') {
        setIsPasswordRecovery(false);
        setBackendProfile(null);
        setAccountDeactivated(false);
        setDeactivationError('');
        syncPromiseRef.current = { token: null, promise: null };
      } else if (event === 'USER_UPDATED') {
        setIsPasswordRecovery(false);
      }

      if (nextSession && (event === 'SIGNED_IN' || event === 'USER_UPDATED')) {
        syncBackendProfile(nextSession);
      } else if (nextSession && event === 'TOKEN_REFRESHED') {
        syncBackendProfile(nextSession, { skipAuthRetry: true });
      }
      setLoading(false);
    });

    return () => {
      mounted = false;
      listener?.subscription?.unsubscribe();
    };
  }, [ensureFreshAccessToken, syncBackendProfile]);

  const getAccessToken = useCallback(async () => {
    if (sessionRef.current?.access_token) {
      return sessionRef.current.access_token;
    }
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token || null;
  }, []);

  const signOut = useCallback(async () => {
    setIsPasswordRecovery(false);
    setUrlAuthError('');
    setBackendProfile(null);
    setAccountDeactivated(false);
    setDeactivationError('');
    sessionRef.current = null;
    if (!supabase) {
      setSession(null);
      return { error: null };
    }
    const { error } = await supabase.auth.signOut();
    setSession(null);
    return { error };
  }, []);

  useEffect(() => {
    setAuthTokenProvider(getAccessToken);
    setUnauthorizedHandler((failedToken = null) => ensureFreshAccessToken(failedToken));
  }, [getAccessToken, ensureFreshAccessToken]);

  const signIn = useCallback(
    async ({ email, password }) => {
      if (!supabase) throw new Error(supabaseConfigError);
      setUrlAuthError('');
      setAccountDeactivated(false);
      setDeactivationError('');
      refreshCooldownUntilRef.current = 0;
      refreshPromiseRef.current = null;
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password
      });
      if (error) throw error;
      sessionRef.current = data.session || null;
      setSession(data.session || null);
      setIsPasswordRecovery(false);
      if (data.session) {
        await syncBackendProfile(data.session);
      }
      return data;
    },
    [syncBackendProfile]
  );

  const signUp = useCallback(async ({ fullName, email, password }) => {
    if (!supabase) throw new Error(supabaseConfigError);
    setUrlAuthError('');
    const redirectTo = `${window.location.origin}/login`;
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: redirectTo,
        data: {
          full_name: fullName.trim()
        }
      }
    });
    if (error) throw error;
    if (data?.session) {
      sessionRef.current = data.session;
      setSession(data.session);
    }
    return data;
  }, []);

  const resendVerificationEmail = useCallback(async (email) => {
    if (!supabase) throw new Error(supabaseConfigError);
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: email.trim(),
      options: {
        emailRedirectTo: `${window.location.origin}/login`
      }
    });
    if (error) throw error;
  }, []);

  const resetPasswordForEmail = useCallback(async (email) => {
    if (!supabase) throw new Error(supabaseConfigError);
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`
    });
    if (error) throw error;
  }, []);

  const updatePassword = useCallback(async (newPassword) => {
    if (!supabase) throw new Error(supabaseConfigError);
    const { data, error } = await supabase.auth.updateUser({
      password: newPassword
    });
    if (error) throw error;
    setIsPasswordRecovery(false);
    return data;
  }, []);

  const refreshProfile = useCallback(async () => {
    return syncBackendProfile(sessionRef.current);
  }, [syncBackendProfile]);

  const clearUrlAuthError = useCallback(() => setUrlAuthError(''), []);

  const user = session?.user || null;
  const profileUser = useMemo(() => {
    const base = buildAuthUser(user);
    if (!base) return null;
    const role = backendProfile?.role || ROLES.INTERVIEWER;
    const permissions = Array.isArray(backendProfile?.permissions)
      ? backendProfile.permissions
      : ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.interviewer;
    const displayName = (backendProfile?.full_name || '').trim() || base.displayName;
    const initials = buildAuthUser({
      ...user,
      email: backendProfile?.email || base.email,
      user_metadata: { ...(user?.user_metadata || {}), full_name: displayName }
    })?.initials || base.initials;

    return {
      ...base,
      appUserId: backendProfile?.app_user_id || null,
      email: backendProfile?.email || base.email,
      displayName,
      initials,
      role,
      roleId: backendProfile?.role_id || null,
      roleLabel: getRoleLabel(role, backendProfile?.role_name),
      isActive: backendProfile ? backendProfile.is_active !== false : true,
      permissions,
      createdAt: backendProfile?.created_at || null,
      lastLoginAt: backendProfile?.last_login_at || null,
      rbacLoaded: Boolean(backendProfile)
    };
  }, [user, backendProfile]);

  const hasPermission = useCallback(
    (perm) => checkPermission(profileUser, perm),
    [profileUser]
  );

  const hasAnyPermission = useCallback(
    (perms) => checkAnyPermission(profileUser, perms),
    [profileUser]
  );

  const value = useMemo(
    () => ({
      session,
      user,
      profileUser,
      backendProfile,
      profileError,
      loading: loading || (Boolean(session) && profileLoading && !backendProfile && !accountDeactivated),
      profileLoading,
      isAuthenticated: Boolean(session && user),
      accountDeactivated,
      deactivationError,
      isPasswordRecovery,
      isSupabaseConfigured,
      supabaseConfigError,
      urlAuthError,
      clearUrlAuthError,
      signIn,
      signUp,
      signOut,
      resendVerificationEmail,
      resetPasswordForEmail,
      updatePassword,
      refreshProfile,
      getAccessToken,
      hasPermission,
      hasAnyPermission
    }),
    [
      session,
      user,
      profileUser,
      backendProfile,
      profileError,
      loading,
      profileLoading,
      accountDeactivated,
      deactivationError,
      isPasswordRecovery,
      urlAuthError,
      clearUrlAuthError,
      signIn,
      signUp,
      signOut,
      resendVerificationEmail,
      resetPasswordForEmail,
      updatePassword,
      refreshProfile,
      getAccessToken,
      hasPermission,
      hasAnyPermission
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider.');
  }
  return ctx;
}
