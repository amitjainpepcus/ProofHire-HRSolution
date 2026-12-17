import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { MailCheck, RefreshCw, ArrowLeft, AlertCircle, CheckCircle2, Mail } from 'lucide-react';
import toast from 'react-hot-toast';
import AuthLayout from './AuthLayout';
import { useAuth } from '../context/AuthContext';
import { isValidEmail } from '../utils/auth';

export default function VerifyEmailScreen() {
  const location = useLocation();
  const { resendVerificationEmail, isSupabaseConfigured } = useAuth();

  const [email, setEmail] = useState(location.state?.email || '');
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [sentMessage, setSentMessage] = useState('');

  const handleResend = async (e) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !isValidEmail(trimmed)) {
      setError('Please enter a valid email address to resend the verification link.');
      return;
    }
    setError('');
    setSentMessage('');
    setResending(true);
    try {
      await resendVerificationEmail(trimmed);
      setSentMessage(`A new verification email has been sent to ${trimmed}.`);
      toast.success('Verification email resent.');
    } catch (err) {
      setError(err?.message || 'Unable to resend verification email.');
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthLayout
      title="Verify your email address"
      subtitle="We sent a confirmation link to complete your ProofHire registration."
      footer={
        <Link
          to="/login"
          className="inline-flex items-center justify-center gap-1.5 w-full text-xs font-semibold text-blue-600 hover:text-blue-700"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Sign In</span>
        </Link>
      }
    >
      <div className="flex items-start gap-3 p-3.5 rounded-xl bg-blue-50/80 border border-blue-200/80 text-xs text-slate-700">
        <MailCheck className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-semibold text-slate-900">Check your inbox</p>
          <p className="leading-relaxed">
            Open the verification email{email ? ` sent to ${email}` : ''} and click the confirmation link, then return here to sign in.
          </p>
        </div>
      </div>

      {sentMessage && (
        <div
          role="status"
          className="flex items-start gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3 font-medium"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
          <span>{sentMessage}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 font-medium"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleResend} noValidate className="space-y-3">
        <div>
          <label htmlFor="verify-email-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
            Didn&apos;t receive the email?
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="verify-email-input"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError('');
              }}
              placeholder="Enter your signup email"
              className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 placeholder-slate-400 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 transition-all"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={resending || !isSupabaseConfigured}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-slate-900 hover:bg-slate-800 text-white shadow-sm transition-colors disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${resending ? 'animate-spin' : ''}`} />
          <span>{resending ? 'Sending link...' : 'Resend Verification Email'}</span>
        </button>
      </form>
    </AuthLayout>
  );
}
