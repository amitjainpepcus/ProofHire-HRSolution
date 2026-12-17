import React from 'react';
import { ShieldCheck, AlertTriangle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function AuthLayout({ title, subtitle, children, footer }) {
  const { isSupabaseConfigured, supabaseConfigError } = useAuth();

  return (
    <div className="min-h-screen bg-slate-100/80 flex flex-col justify-center items-center px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="w-12 h-12 rounded-xl bg-slate-900 flex items-center justify-center text-white shadow-sm border border-slate-800 mb-3">
            <ShieldCheck className="w-6 h-6 text-blue-400" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">ProofHire</h1>
          <p className="text-xs text-slate-500 mt-1">
            Evidence-based candidate screening for recruiting teams
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm p-6 sm:p-8 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
            {subtitle && <p className="text-xs text-slate-500 mt-1">{subtitle}</p>}
          </div>

          {!isSupabaseConfigured && (
            <div
              role="alert"
              className="flex items-start gap-2.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3"
            >
              <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
              <span>{supabaseConfigError}</span>
            </div>
          )}

          {children}

          {footer && <div className="pt-4 border-t border-slate-100">{footer}</div>}
        </div>
      </div>
    </div>
  );
}
