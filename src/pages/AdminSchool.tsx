import { useEffect, useState, type FormEvent } from 'react';
import type { Page } from '../types';
import { apiSend, ApiRequestError, useApiData } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Badge, Button, Card, copyText, Field, Input, PageHeader, PageStatus, Select } from '../components/ui';
import type { AiStatus } from '../lib/ai';

interface Props { setPage: (p: Page) => void; }

interface School {
  name: string;
  shortName: string;
  address: string;
  contactEmail: string;
  timezone: string;
  academicYear: number;
  term: number;
  walletPrefix: string;
  aiProvider: 'platform' | 'school';
  hasSchoolApiKey: boolean;
  aiMarkingEnabled: boolean;
}

const blank: School = { name: '', shortName: '', address: '', contactEmail: '', timezone: 'Australia/Brisbane', academicYear: new Date().getFullYear(), term: 1, walletPrefix: 'DSW', aiMarkingEnabled: false, aiProvider: 'platform', hasSchoolApiKey: false, };
const TIMEZONES = ['Australia/Brisbane', 'Australia/Sydney', 'Australia/Melbourne', 'Australia/Hobart', 'Australia/Adelaide', 'Australia/Darwin', 'Australia/Perth', 'Pacific/Auckland'];

export default function AdminSchool(_: Props) {
  const { refresh } = useAuth();
  const loaded = useApiData<{ school: School | null; staffCode: string | null; staffCodeEnabled: boolean; ai: Omit<AiStatus, 'markingEnabled'> }>('/admin/school', {
    school: { ...blank, name: 'Northview Secondary College', aiMarkingEnabled: true },
    staffCode: 'K7Q2-M9XD-4PLA',
    staffCodeEnabled: true,
    ai: { mode: 'offline', model: 'offline-demo', label: 'Offline demo (not real AI)' },
  });
  // The last saved settings, so the AI switch can save on its own without saving half-finished edits in the form.
  const [saved, setSaved] = useState<School | null>(null);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [staff, setStaff] = useState<{ staffCode: string | null; staffCodeEnabled: boolean }>({ staffCode: null, staffCodeEnabled: false });
  const [staffMessage, setStaffMessage] = useState<string | null>(null);
  const [form, setForm] = useState<School>(blank);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [aiProvider, setAiProvider] = useState<'platform' | 'school'>('platform');
  const [schoolApiKey, setSchoolApiKey] = useState('');
  const [clearSchoolApiKey, setClearSchoolApiKey] = useState(false);
  const [aiSettingsBusy, setAiSettingsBusy] = useState(false);
  const [aiSettingsMessage, setAiSettingsMessage] = useState<string | null>(null);

  useEffect(() => {
    if (loaded.ready) {
      setForm(loaded.data.school ?? blank);
      setSaved(loaded.data.school);
      setAiProvider(loaded.data.school?.aiProvider ?? 'platform');
      setStaff({ staffCode: loaded.data.staffCode, staffCodeEnabled: loaded.data.staffCodeEnabled });
    }
  }, [loaded.ready, loaded.data]);

  const updateStaffCode = async (body: { enabled?: boolean; regenerate?: boolean }) => {
    if (body.regenerate && !window.confirm('Make a new staff code? The old one stops working straight away.')) return;
    setStaffMessage(null);
    try {
      setStaff(await apiSend('POST', '/admin/school/staff-code', body));
    } catch (err) {
      setStaffMessage(err instanceof ApiRequestError ? err.message : 'That didn’t work');
    }
  };

  const setAiMarking = async (enabled: boolean) => {
    if (!saved) return;
    setAiMessage(null);
    try {
      await apiSend('PUT', '/admin/school', { ...saved, aiMarkingEnabled: enabled });
      setSaved({ ...saved, aiMarkingEnabled: enabled });
      setForm((current) => ({ ...current, aiMarkingEnabled: enabled }));
      setAiMessage(enabled ? 'AI marking help is on.' : 'AI marking help is off.');
    } catch (err) {
      setAiMessage(err instanceof ApiRequestError ? err.message : 'That didn’t work');
    }
  };

  const saveAiSettings = async () => {
  setAiSettingsBusy(true);
  setAiSettingsMessage(null);

  try {
    const result = await apiSend<{
      ok: boolean;
      aiProvider: 'platform' | 'school';
      hasSchoolApiKey: boolean;
    }>('PUT', '/admin/school/ai', {
      aiProvider,
      ...(schoolApiKey.trim() ? { anthropicApiKey: schoolApiKey.trim() } : {}),
      ...(clearSchoolApiKey ? { clearSchoolApiKey: true } : {}),
    });

    setAiProvider(result.aiProvider);
    setSchoolApiKey('');
    setClearSchoolApiKey(false);

    if (saved) {
      setSaved({ ...saved, aiProvider: result.aiProvider, hasSchoolApiKey: result.hasSchoolApiKey });
    }

    setForm((current) => ({
      ...current,
      aiProvider: result.aiProvider,
      hasSchoolApiKey: result.hasSchoolApiKey,
    }));

    setAiSettingsMessage('AI provider settings saved.');
  } catch (err) {
    setAiSettingsMessage(err instanceof ApiRequestError ? err.message : 'Could not save AI settings');
  } finally {
    setAiSettingsBusy(false);
  }
};

  if (!loaded.ready) return <PageStatus error={loaded.error} onRetry={loaded.reload} />;
  const set = (key: keyof School) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await apiSend('PUT', '/admin/school', form);
      setSaved(form);
      await refresh();
      setMessage({ tone: 'green', text: 'School settings saved.' });
    } catch (err) {
      setMessage({ tone: 'red', text: err instanceof ApiRequestError ? err.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-8 max-w-3xl">
      <PageHeader eyebrow="Administration" accent="blue" title="School settings" subtitle={loaded.data.school ? 'These details appear on student wallets and shared credentials.' : 'Enter your school’s details to get started.'} />
      <Card>
        <form onSubmit={save} className="grid sm:grid-cols-2 gap-4">
          <Field label="School name" className="sm:col-span-2">
            <Input required value={form.name} onChange={set('name')} placeholder="e.g. Kelvin Grove State College" />
          </Field>
          <Field label="Short name" hint="Shown in authenticator apps">
            <Input value={form.shortName} onChange={set('shortName')} placeholder="e.g. KGSC" />
          </Field>
          <Field label="Contact email">
            <Input type="email" value={form.contactEmail} onChange={set('contactEmail')} placeholder="admin@school.edu.au" />
          </Field>
          <Field label="Address" className="sm:col-span-2">
            <Input value={form.address} onChange={set('address')} />
          </Field>
          <Field label="Academic year">
            <Input type="number" min={2000} max={2100} value={form.academicYear} onChange={set('academicYear')} />
          </Field>
          <Field label="Current term">
            <Select value={form.term} onChange={set('term')}>
              {[1, 2, 3, 4].map((t) => <option key={t} value={t}>Term {t}</option>)}
            </Select>
          </Field>
          <Field label="Time zone">
            <Select value={form.timezone} onChange={set('timezone')}>
              {[...new Set([form.timezone, ...TIMEZONES])].map((tz) => <option key={tz} value={tz}>{tz}</option>)}
            </Select>
          </Field>
          <Field label="Wallet ID prefix" hint={`New wallets look like ${form.walletPrefix || 'DSW'}-${form.academicYear}-JS-4821. Set by Kanavoogle, so every school's is different.`}>
            <Input readOnly disabled value={form.walletPrefix} />
          </Field>
          {message && <div className="sm:col-span-2"><Alert tone={message.tone}>{message.text}</Alert></div>}
          <div className="sm:col-span-2">
            <Button type="submit" accent="blue" busy={busy}>Save settings</Button>
          </div>
        </form>
      </Card>
      <Card className="mt-6">
        <h2 className="font-display font-semibold text-gray-900 mb-1">Staff sign-up code</h2>
        <p className="text-sm text-gray-500 font-body mb-4">
          Teachers can create their own account with this code (they must set up two-factor authentication). Students sign up with a class code
          instead, which each class’s teacher controls. Turn the staff code off when you don’t need it.
        </p>
        {staff.staffCodeEnabled && staff.staffCode ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-mono text-lg font-semibold tracking-[0.15em] text-gray-900">{staff.staffCode}</span>
            <Button variant="secondary" onClick={async () => setStaffMessage((await copyText(staff.staffCode!)) ? 'Copied' : 'Copy failed')}>Copy</Button>
            <Button variant="ghost" onClick={() => updateStaffCode({ regenerate: true })}>New code</Button>
            <Button variant="ghost" className="text-red-600" onClick={() => updateStaffCode({ enabled: false })}>Turn off</Button>
          </div>
        ) : (
          <Button accent="blue" variant="secondary" disabled={!loaded.data.school} onClick={() => updateStaffCode({ enabled: true })}>
            {loaded.data.school ? 'Turn on staff code' : 'Save the school settings first'}
          </Button>
        )}
        {staffMessage && <p className="text-xs text-gray-500 font-body mt-2" aria-live="polite">{staffMessage}</p>}
      </Card>
      <Card className="mt-6">
        <div className="flex flex-wrap items-center gap-2 mb-1">
          <h2 className="font-display font-semibold text-gray-900">AI assistant</h2>
          {loaded.data.ai.mode === 'claude' && <Badge tone="purple">On · {loaded.data.ai.label}</Badge>}
          {loaded.data.ai.mode === 'offline' && <Badge tone="amber">Offline demo · not real AI</Badge>}
          {loaded.data.ai.mode === 'off' && <Badge>Not set up</Badge>}
        </div>
        <p className="text-sm text-gray-500 font-body mb-4">
          Teachers can ask the AI to draft new questions (a second AI checks each one), suggest marks for written answers and draft feedback.
          Everything the AI makes waits for a teacher: questions must be approved and marks are only saved when a teacher saves them.
        </p>
        <div className="mb-5 space-y-4">
          <Field label="AI API provider" hint="Choose who pays for Anthropic API usage.">
            <Select
              value={aiProvider}
              onChange={(e) => setAiProvider(e.target.value as 'platform' | 'school')}
            >
              <option value="platform">Platform-managed (Kanavoogle pays)</option>
              <option value="school">School-managed (school pays)</option>
            </Select>
          </Field>

          {aiProvider === 'school' && (
            <div className="space-y-3">
              <Field
                label="School Anthropic API key"
                hint={saved?.hasSchoolApiKey
                  ? 'A key is saved. Enter a new key only if you want to replace it.'
                  : 'No school key is saved. Add an Anthropic API key to enable school-managed AI.'}
              >
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={schoolApiKey}
                  onChange={(e) => {
                    setSchoolApiKey(e.target.value);
                    setClearSchoolApiKey(false);
                  }}
                  placeholder={saved?.hasSchoolApiKey ? 'Enter a new key to replace it' : 'sk-ant-...'}
                />
              </Field>

              {saved?.hasSchoolApiKey && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-red-600"
                  onClick={() => {
                    setClearSchoolApiKey(true);
                    setSchoolApiKey('');
                  }}
                >
                  Clear saved school key
                </Button>
              )}

              {clearSchoolApiKey && (
                <Alert tone="amber">The saved school key will be cleared when you save.</Alert>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" accent="blue" busy={aiSettingsBusy} onClick={saveAiSettings}>
              Save AI provider settings
            </Button>
            {aiSettingsMessage && <span className="text-sm text-gray-500">{aiSettingsMessage}</span>}
          </div>
        </div>
        {loaded.data.ai.mode === 'off' && (
          <div className="mb-4">
            <Alert tone="amber">
              No Anthropic API key is set up yet. Choose School-managed above and add your school&apos;s key, or ask Kanavoogle to add the shared one.
              Keys are stored encrypted on the server and never sent to browsers.
            </Alert>
          </div>
        )}
        {loaded.data.ai.mode === 'offline' && (
          <div className="mb-4">
            <Alert tone="amber">
              This server is running a scripted stand-in so the AI screens can be shown without an API key. Its questions and suggestions are not from a real AI model.
              Add an Anthropic API key above (or ask Kanavoogle to) for the real thing.
            </Alert>
          </div>
        )}
        <label className="flex items-start gap-3 rounded-xl border border-[#E8EAF0] px-4 py-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-violet-600"
            disabled={!saved}
            checked={Boolean(saved?.aiMarkingEnabled)}
            onChange={(e) => setAiMarking(e.target.checked)}
          />
          <span>
            <span className="block text-sm font-semibold text-gray-900 font-body">Let teachers use AI when marking</span>
            <span className="block text-xs text-gray-500 font-body mt-0.5">
              Students&apos; written answers are sent to the AI provider (Anthropic) without names, emails or wallet IDs. Check this fits your school&apos;s privacy policy
              and tell families before turning it on.
            </span>
          </span>
        </label>
        {!saved && <p className="text-xs text-gray-500 font-body mt-2">Save the school settings first.</p>}
        {aiMessage && <p className="text-xs text-gray-500 font-body mt-2" aria-live="polite">{aiMessage}</p>}
      </Card>
    </div>
  );
}
