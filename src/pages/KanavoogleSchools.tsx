import { useState } from 'react';
import type { Page } from '../types';
import { ApiRequestError, apiSend, openSchool, useApiData } from '../lib/api';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, PageStatus, copyText } from '../components/ui';

interface Props { setPage: (p: Page) => void; }

interface SchoolRow {
  slug: string;
  name: string;
  walletPrefix: string;
  status: 'active' | 'suspended';
  created: string;
  students: number;
  teachers: number;
  admins: number;
  classes: number;
  assessments: number;
  results: number;
  waitingCoins: number;
  lastActivity: string | null;
}

// Design preview sample data, same shape as GET /api/platform/schools.
const sample: { schools: SchoolRow[] } = {
  schools: [
    { slug: 'riverside', name: 'Riverside High School', walletPrefix: 'RHS', status: 'active', created: '2 Dec 2026, 9:14 am', students: 412, teachers: 31, admins: 2, classes: 18, assessments: 9, results: 1204, waitingCoins: 0, lastActivity: '8 Dec 2026, 3:02 pm' },
    { slug: 'hillcrest', name: 'Hillcrest College', walletPrefix: 'HCC', status: 'active', created: '5 Dec 2026, 11:40 am', students: 0, teachers: 1, admins: 1, classes: 0, assessments: 0, results: 0, waitingCoins: 0, lastActivity: '5 Dec 2026, 11:52 am' },
  ],
};

const blank = { name: '', shortName: '', walletPrefix: '', timezone: 'Australia/Brisbane', firstName: '', lastName: '', email: '' };

/** "Riverside High School" → "RHS" */
const initials = (name: string) => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).map((w) => w[0].toUpperCase()).join('').slice(0, 4);

export default function KanavoogleSchools(_: Props) {
  const list = useApiData('/platform/schools', sample);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; email: string; temporaryPassword: string } | null>(null);
  const [resetting, setResetting] = useState<SchoolRow | null>(null);
  const [resetEmail, setResetEmail] = useState('');
  const [resetResult, setResetResult] = useState<{ name: string; temporaryPassword: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (!list.ready) return <PageStatus error={list.error} onRetry={list.reload} />;
  const schools = list.data.schools;
  const address = window.location.origin;

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await apiSend<{ name: string; admin: { email: string; temporaryPassword: string } }>('POST', '/platform/schools', {
        name: form.name,
        shortName: form.shortName,
        walletPrefix: form.walletPrefix,
        timezone: form.timezone,
        admin: { firstName: form.firstName, lastName: form.lastName, email: form.email },
      });
      setAdding(false);
      setForm(blank);
      setCreated({ name: result.name, email: result.admin.email, temporaryPassword: result.admin.temporaryPassword });
      list.reload();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Could not add the school');
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (school: SchoolRow, status: 'active' | 'suspended') => {
    if (status === 'suspended' && !window.confirm(`Pause ${school.name}? Everyone at the school is signed out and can't sign in until you reactivate it. Nothing is deleted.`)) return;
    try {
      await apiSend('PATCH', `/platform/schools/${school.slug}`, { status });
      setNotice(status === 'suspended' ? `${school.name} is paused.` : `${school.name} is active again.`);
      list.reload();
    } catch (err) {
      setNotice(err instanceof ApiRequestError ? err.message : 'Could not change the school');
    }
  };

  const reset = async () => {
    if (!resetting) return;
    setBusy(true);
    setError(null);
    try {
      setResetResult(await apiSend<{ name: string; temporaryPassword: string }>('POST', `/platform/schools/${resetting.slug}/reset-account`, { email: resetEmail }));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Could not reset the password');
    } finally {
      setBusy(false);
    }
  };

  const handover = created ? `Digital Skills Wallet for ${created.name}\nSign in at: ${address}\nEmail: ${created.email}\nTemporary password: ${created.temporaryPassword}\nAt first sign-in you'll choose your own password and set up an authenticator app.` : '';

  return (
    <div className="p-6 max-w-6xl">
      <PageHeader
        eyebrow="Kanavoogle"
        title="Schools"
        subtitle="Every school on this system. Each school's data is kept separate; open a school to work in it as its administrator would."
        actions={<Button onClick={() => { setError(null); setAdding(true); }}>+ Add a school</Button>}
      />
      {notice && <div className="mb-4"><Alert tone="green">{notice}</Alert></div>}

      {schools.length === 0 ? (
        <Card>
          <EmptyState icon="🏫" title="No schools yet">Add the first school. You'll get a temporary password to give its administrator.</EmptyState>
        </Card>
      ) : (
        <Card padded={false}>
          <table className="w-full text-sm font-body">
            <thead>
              <tr className="text-left text-xs text-gray-400 uppercase tracking-wider border-b border-[#E8EAF0]">
                <th className="px-4 py-3">School</th>
                <th className="px-4 py-3">People</th>
                <th className="px-4 py-3">Results</th>
                <th className="px-4 py-3">Last activity</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {schools.map((s) => (
                <tr key={s.slug} className="border-b border-[#F3F4F8] last:border-0 align-top">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-gray-900">{s.name}</div>
                    <div className="text-xs text-gray-500 mt-0.5">Web name {s.slug} · wallet IDs start {s.walletPrefix}</div>
                    <div className="mt-1 flex gap-1.5">
                      {s.status === 'suspended' ? <Badge tone="amber">Paused</Badge> : <Badge tone="green">Active</Badge>}
                      {s.waitingCoins > 0 && <Badge tone="amber">{s.waitingCoins} coins waiting for the blockchain</Badge>}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-gray-700">
                    {s.students} students · {s.teachers} teachers
                    <div className="text-xs text-gray-500">{s.admins} admin{s.admins === 1 ? '' : 's'} · {s.classes} classes</div>
                  </td>
                  <td className="px-4 py-3 text-gray-700">
                    {s.results} released
                    <div className="text-xs text-gray-500">{s.assessments} assessments published</div>
                  </td>
                  <td className="px-4 py-3 text-gray-500 text-xs">{s.lastActivity ?? 'None yet'}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-2 justify-end">
                      <Button className="!py-1.5 text-xs" disabled={list.source !== 'live'} onClick={() => openSchool(s.slug, s.name)}>Open school</Button>
                      <Button variant="secondary" className="!py-1.5 text-xs" onClick={() => { setError(null); setResetResult(null); setResetEmail(''); setResetting(s); }}>Reset a password</Button>
                      {s.status === 'active'
                        ? <Button variant="ghost" className="!py-1.5 text-xs" onClick={() => setStatus(s, 'suspended')}>Pause</Button>
                        : <Button variant="ghost" className="!py-1.5 text-xs" onClick={() => setStatus(s, 'active')}>Reactivate</Button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {adding && (
        <Modal
          title="Add a school"
          onClose={() => setAdding(false)}
          wide
          footer={
            <>
              <Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
              <Button busy={busy} disabled={!form.name.trim() || !form.walletPrefix || !form.firstName.trim() || !form.lastName.trim() || !form.email.trim()} onClick={add}>Add school</Button>
            </>
          }
        >
          <div className="space-y-4">
            {error && <Alert>{error}</Alert>}
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="School name">
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, walletPrefix: form.walletPrefix || '' })} onBlur={() => !form.walletPrefix && setForm((f) => ({ ...f, walletPrefix: initials(f.name) }))} placeholder="e.g. Riverside High School" />
              </Field>
              <Field label="Short name (optional)" hint="Shown in the app and in authenticator apps.">
                <Input value={form.shortName} onChange={(e) => setForm({ ...form, shortName: e.target.value })} placeholder="e.g. Riverside" />
              </Field>
              <Field label="Wallet ID prefix" hint={`2-6 letters, different for every school. Wallet IDs look like ${form.walletPrefix || 'RHS'}-2026-JS-4821.`}>
                <Input maxLength={6} value={form.walletPrefix} onChange={(e) => setForm({ ...form, walletPrefix: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') })} />
              </Field>
              <Field label="Time zone">
                <Input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} />
              </Field>
            </div>
            <div className="text-xs font-semibold text-gray-700 font-body pt-2">The school's first administrator</div>
            <div className="grid sm:grid-cols-3 gap-4">
              <Field label="First name"><Input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} /></Field>
              <Field label="Last name"><Input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} /></Field>
              <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            </div>
            <p className="text-xs text-gray-500 font-body">You'll get a temporary password to give them. At first sign-in they choose their own password and set up an authenticator app, then add the school's staff and students.</p>
          </div>
        </Modal>
      )}

      {created && (
        <Modal title={`${created.name} is ready`} onClose={() => { setCreated(null); setCopied(false); }} footer={<Button onClick={() => { setCreated(null); setCopied(false); }}>Done</Button>}>
          <Alert tone="amber">Copy this now: the temporary password won't be shown again.</Alert>
          <pre className="mt-4 p-4 rounded-xl bg-gray-50 border border-[#E8EAF0] text-sm font-mono whitespace-pre-wrap text-gray-800">{handover}</pre>
          <div className="mt-3">
            <Button variant="secondary" onClick={async () => setCopied(await copyText(handover))}>{copied ? 'Copied ✓' : 'Copy for the administrator'}</Button>
          </div>
        </Modal>
      )}

      {resetting && (
        <Modal
          title={`Reset a password at ${resetting.name}`}
          onClose={() => setResetting(null)}
          footer={resetResult ? <Button onClick={() => setResetting(null)}>Done</Button> : (
            <>
              <Button variant="secondary" onClick={() => setResetting(null)}>Cancel</Button>
              <Button busy={busy} disabled={!resetEmail.trim()} onClick={reset}>Reset password</Button>
            </>
          )}
        >
          {resetResult ? (
            <div className="space-y-3 text-sm font-body">
              <Alert tone="amber">Copy this now: it won't be shown again.</Alert>
              <p>New temporary password for <strong>{resetResult.name}</strong>:</p>
              <div className="font-mono text-base p-3 rounded-lg bg-gray-50 border border-[#E8EAF0]">{resetResult.temporaryPassword}</div>
              <p className="text-gray-500">They choose a new password, and staff set up their authenticator app again, at next sign-in.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {error && <Alert>{error}</Alert>}
              <p className="text-sm text-gray-600 font-body">For anyone at this school who is locked out, including its administrator. Their 2FA is reset too.</p>
              <Field label="Their email"><Input type="email" value={resetEmail} onChange={(e) => setResetEmail(e.target.value)} /></Field>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
