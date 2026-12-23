import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { ShieldCheck, Loader2, ShieldAlert, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

function AuthLoadingScreen() {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4">
      <div className="w-12 h-12 rounded-xl bg-slate-900 flex items-center justify-center text-white shadow-sm border border-slate-800 mb-3">
        <ShieldCheck className="w-6 h-6 text-blue-400" />
      </div>
      <div className="flex items-center gap-2 text-sm font-medium text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
        <span>Restoring your ProofHire session...</span>
      </div>
    </div>
  );
}

function DeactivatedAccountScreen({ message, onLogout }) {
  return (
    <div className="min-h-screen bg-slate-100/80 flex flex-col items-center justify-center px-4">
      <div className="w-full max-w-md bg-white rounded-2xl border border-rose-200 shadow-sm p-6 sm:p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-semibold text-slate-900">Account Deactivated</h2>
        <p className="text-xs text-slate-600 leading-relaxed">
          {message || 'Your account has been deactivated. Contact a Super Admin to restore access.'}
        </p>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  );
}

export function ProtectedRoute({
  children,
  requiredPermission = null,
  requiredPermissions = null,
  requiredRole = null,
  fallbackPath = '/'
}) {
  const {
    isAuthenticated,
    loading,
    profileUser,
    accountDeactivated,
    deactivationError,
    signOut,
    hasPermission,
    hasAnyPermission
  } = useAuth();
  const location = useLocation();

  if (loading) {
    return <AuthLoadingScreen />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (accountDeactivated) {
    return <DeactivatedAccountScreen message={deactivationError} onLogout={signOut} />;
  }

  if (requiredRole && (profileUser?.role || '').toLowerCase() !== requiredRole.toLowerCase()) {
    return <Navigate to={fallbackPath} replace />;
  }

  if (requiredPermission && !hasPermission(requiredPermission)) {
    return <Navigate to={fallbackPath} replace />;
  }

  if (Array.isArray(requiredPermissions) && requiredPermissions.length > 0 && !hasAnyPermission(requiredPermissions)) {
    return <Navigate to={fallbackPath} replace />;
  }

  return children;
}

export function PublicOnlyRoute({ children }) {
  const { isAuthenticated, isPasswordRecovery, loading } = useAuth();

  if (loading) {
    return <AuthLoadingScreen />;
  }

  if (isAuthenticated && !isPasswordRecovery) {
    return <Navigate to="/" replace />;
  }

  return children;
}
