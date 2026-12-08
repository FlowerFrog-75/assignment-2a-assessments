import { useState } from 'react';
import type { Page } from '../types';
import { ApiRequestError, apiSend, useApiData } from '../lib/api';
import { Alert, Badge, Button, Card, Field, Input, Modal, PageHeader, PageStatus } from '../components/ui';

interface Props { setPage: (p: Page) => void; }

interface Member { id: string; name: string; email: string; status: 'active' | 'deactivated'; twoFactor: boolean; lastLogin: string | null; me: boolean }

// Design preview sample data, same shape as GET /api/platform/team.
const sample: { team: Member[] } = {
  team: [{ id: '1', name: 'Kim Kanavoogle', email: 'ops@kanavoogle.preview', status: 'active', twoFactor: true, lastLogin: '8 Dec 2026, 2:58 pm', me: true }],
};

export default function KanavoogleTeam(_: Props) {
  const list = useApiData('/platform/team', sample);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState<{ who: string; value: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!list.ready) return <PageStatus error={list.error} onRetry={list.reload} />;

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await apiSend<{ email: string; temporaryPassword: string }>('POST', '/platform/team', form);
      setAdding(false);
      setForm({ firstName: '', lastName: '', email: '' });
      setPassword({ who: result.email, value: result.temporaryPassword });
      list.reload();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Could not add them');
    } finally {
      setBusy(false);
    }
  };

  const act = async (m: Member, action: 'deactivate' | 'reactivate' | 'reset') => {
    setNotice(null);
    if (action === 'deactivate' && !window.confirm(`Remove ${m.name}'s access? They're signed out straight away.`)) return;
    try {
      if (action === 'reset') {
        const result = await apiSend<{ temporaryPassword: string }>('POST', `/platform/team/${m.id}/reset`);
        setPassword({ who: m.email, value: result.temporaryPassword });
      } else {
        await apiSend('PATCH', `/platform/team/${m.id}`, { status: action === 'deactivate' ? 'deactivated' : 'active' });
        setNotice(action === 'deactivate' ? `${m.name} no longer has access.` : `${m.name} has access again.`);
      }
      list.reload();
    } catch (err) {
      setNotice(err instanceof ApiRequestError ? err.message : 'That didn’t work');
    }
  };

  return (
    <div className="p-6 max-w-4xl">
      <PageHeader
        eyebrow="Kanavoogle"
        title="Kanavoogle team"
        subtitle="People at Kanavoogle who can manage schools and see this system. They aren't part of any school."
        actions={<Button onClick={() => { setError(null); setAdding(true); }}>+ Add a person</Button>}
      />
      {notice && <div className="mb-4"><Alert tone="blue">{notice}</Alert></div>}
      <Card padded={false}>
        <ul>
          {list.data.team.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-4 border-b border-[#F3F4F8] last:border-0 font-body">
              <div className="flex-1 min-w-0">
                <div className="font-semibold text-gray-900 text-sm">{m.name}{m.me && <span className="text-gray-400 font-normal"> (you)</span>}</div>
                <div className="text-xs text-gray-500">{m.email} · last sign-in {m.lastLogin ?? 'never'}</div>
              </div>
              {m.status === 'deactivated' ? <Badge>No access</Badge> : m.twoFactor ? <Badge tone="green">2FA on</Badge> : <Badge tone="amber">Hasn't signed in yet</Badge>}
              {!m.me && (
                <div className="flex gap-2">
                  <Button variant="secondary" className="!py-1.5 text-xs" onClick={() => act(m, 'reset')}>Reset password</Button>
                  {m.status === 'active'
                    ? <Button variant="ghost" className="!py-1.5 text-xs" onClick={() => act(m, 'deactivate')}>Remove access</Button>
                    : <Button variant="ghost" className="!py-1.5 text-xs" onClick={() => act(m, 'reactivate')}>Give access</Button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>

      {adding && (
        <Modal
          title="Add someone from Kanavoogle"
          onClose={() => setAdding(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
              <Button busy={busy} disabled={!form.firstName.trim() || !form.lastName.trim() || !form.email.trim()} onClick={add}>Add</Button>
            </>
          }
        >
          <div className="space-y-4">
            {error && <Alert>{error}</Alert>}
            <div className="grid grid-cols-2 gap-4">
              <Field label="First name"><Input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} /></Field>
              <Field label="Last name"><Input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} /></Field>
            </div>
            <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <p className="text-xs text-gray-500 font-body">They'll be able to open any school, including student records. You'll get a temporary password to give them.</p>
          </div>
        </Modal>
      )}

      {password && (
        <Modal title="Temporary password" onClose={() => setPassword(null)} footer={<Button onClick={() => setPassword(null)}>Done</Button>}>
          <div className="space-y-3 text-sm font-body">
            <Alert tone="amber">Copy this now: it won't be shown again.</Alert>
            <p>For <strong>{password.who}</strong>. Sign in at {window.location.origin}</p>
            <div className="font-mono text-base p-3 rounded-lg bg-gray-50 border border-[#E8EAF0]">{password.value}</div>
            <p className="text-gray-500">At first sign-in they choose their own password and set up an authenticator app.</p>
          </div>
        </Modal>
      )}
    </div>
  );
}
