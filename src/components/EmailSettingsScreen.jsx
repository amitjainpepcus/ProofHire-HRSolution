import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { Settings, ShieldAlert, CheckCircle2, Play, Save } from 'lucide-react';
import { getEmailSettings, updateEmailSettings, testEmailSettings } from '../services/api';

export default function EmailSettingsScreen() {
  const [settings, setSettings] = useState(null);
  const [testResult, setTestResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getEmailSettings();
      setSettings(res.settings || null);
    } catch (e) {
      toast.error(e.message || 'Failed to load email settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await updateEmailSettings({
        mode: 'development',
        active_provider: settings.active_provider,
        from_name: settings.from_name,
        from_email: settings.from_email,
        company_name: settings.company_name,
        reply_to_email: settings.reply_to_email,
        smtp_host_placeholder: settings.smtp_host_placeholder,
        smtp_port_placeholder: Number(settings.smtp_port_placeholder || 587),
        smtp_username_placeholder: settings.smtp_username_placeholder,
        api_provider_region_placeholder: settings.api_provider_region_placeholder
      });
      setSettings(res.settings);
      toast.success('Email settings saved in Development Mode.');
    } catch (err) {
      toast.error(err.message || 'Failed to save email settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    try {
      const res = await testEmailSettings();
      setTestResult(res);
      toast.success('Configuration check complete (Development Mode active).');
    } catch (err) {
      toast.error(err.message || 'Failed to test email settings.');
    }
  };

  if (loading || !settings) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-6">
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500">
          Loading email provider settings...
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
      <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
        <div className="space-y-1 text-xs text-amber-950">
          <div className="font-bold">Email provider is not configured.</div>
          <p>
            ProofHire is operating in <strong>Development Mode</strong> with <strong>MockEmailProvider</strong>. Production external email sending (SMTP, Resend, SendGrid) remains disabled and no API keys or SMTP credentials are requested or stored.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Current Mode</div>
          <div className="text-lg font-bold text-blue-700 mt-1">Development Mode</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Production Mode: Disabled</div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Provider Status</div>
          <div className="text-lg font-bold text-amber-700 mt-1">Not Configured</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Email provider is not configured.</div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Active Handler</div>
          <div className="text-lg font-bold text-slate-900 mt-1">MockEmailProvider</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Writes Simulated records to Outbox</div>
        </div>
      </div>

      <form onSubmit={handleSave} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-blue-600" />
            <h2 className="text-sm font-bold text-slate-900">Provider Configuration & Placeholders</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTest}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100"
            >
              <Play className="w-3.5 h-3.5" /> Test Configuration
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Execution Mode</label>
            <select
              value={settings.mode}
              disabled
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-slate-100 text-slate-700"
            >
              <option value="development">Development Mode (MockEmailProvider Active)</option>
              <option value="production" disabled>
                Production Mode (Locked — Provider Not Configured)
              </option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Target Provider Interface (Future Integration)
            </label>
            <select
              value={settings.active_provider || 'mock'}
              onChange={(e) => setSettings({ ...settings, active_provider: e.target.value })}
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
            >
              <option value="mock">MockEmailProvider (Development Default)</option>
              <option value="smtp">SMTP (Future Placeholder)</option>
              <option value="resend">Resend (Future Placeholder)</option>
              <option value="sendgrid">SendGrid (Future Placeholder)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Sender Display Name</label>
            <input
              type="text"
              value={settings.from_name || ''}
              onChange={(e) => setSettings({ ...settings, from_name: e.target.value })}
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Sender Email Placeholder</label>
            <input
              type="email"
              value={settings.from_email || ''}
              onChange={(e) => setSettings({ ...settings, from_email: e.target.value })}
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Company Name Variable</label>
            <input
              type="text"
              value={settings.company_name || ''}
              onChange={(e) => setSettings({ ...settings, company_name: e.target.value })}
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              SMTP / Relay Host Placeholder (Optional, Non-Secret)
            </label>
            <input
              type="text"
              value={settings.smtp_host_placeholder || ''}
              onChange={(e) => setSettings({ ...settings, smtp_host_placeholder: e.target.value })}
              placeholder="e.g. smtp.example.com (not connected)"
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
            />
          </div>
        </div>

        {testResult && (
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
            <div className="font-bold text-slate-900 inline-flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              Configuration Test Result
            </div>
            <div className="text-slate-700">{testResult.message}</div>
            <div className="text-[11px] text-slate-500">
              Development Simulation Ready: {String(testResult.development_simulation_ready)} • Production Ready: {String(testResult.production_ready)} • External Delivery Enabled: {String(testResult.external_delivery_enabled)}
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
