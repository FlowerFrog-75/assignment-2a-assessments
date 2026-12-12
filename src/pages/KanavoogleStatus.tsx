import { useState } from 'react';
import type { Page } from '../types';
import { apiSend, ApiRequestError, useApiData } from '../lib/api';
import { Alert, Badge, Button, Card, Field, Input, PageHeader, PageStatus } from '../components/ui';
import type { AiStatus } from '../lib/ai';

interface Props { setPage: (p: Page) => void; }

interface Check { key: string; label: string; ok: boolean; detail: string; action?: string }
interface Status { ok: boolean; checks: Check[]; schools: { active: number; suspended: number }; version: string }

// Design preview sample data, same shape as GET /api/platform/status.
const sample: Status = {
  ok: false,
  checks: [
    { key: 'database', label: 'Database', ok: true, detail: 'Answering (2 ms)' },
    { key: 'blockchain', label: 'Blockchain', ok: true, detail: "Running, 214 blocks (read with Kanavoogle's own copy)" },
    { key: 'coins', label: 'Skill coins on the blockchain', ok: true, detail: 'Every coin is recorded' },
    { key: 'backup', label: 'Backups', ok: false, detail: 'No backup recorded yet. They run every night at 2:30.', action: 'To run one now, on the server: sudo dsw backup' },
    { key: 'disk', label: 'Disk space', ok: true, detail: '31.2 GB free' },
    { key: 'ai', label: 'AI assistant', ok: true, detail: 'Claude (claude-opus-5-5)' },
  ],
  schools: { active: 2, suspended: 0 },
  version: 'development',
};

export default function KanavoogleStatus(_: Props) {
  const status = useApiData('/platform/status', sample);
  if (!status.ready) return <PageStatus error={status.error} onRetry={status.reload} />;
  const { ok, checks, schools, version } = status.data;
  const problems = checks.filter((c) => !c.ok);

  return (
    <div className="p-6 max-w-4xl">
      <PageHeader
        eyebrow="Kanavoogle"
        title="System status"
        subtitle={`${schools.active} school${schools.active === 1 ? '' : 's'} active${schools.suspended ? `, ${schools.suspended} paused` : ''} · version ${version}`}
        actions={<Button variant="secondary" onClick={status.reload}>Check again</Button>}
      />

      <div className={`mb-6 rounded-2xl border p-5 font-body ${ok ? 'bg-emerald-50 border-emerald-100' : 'bg-amber-50 border-amber-200'}`}>
        <div className={`font-display font-semibold text-lg ${ok ? 'text-emerald-800' : 'text-amber-900'}`}>
          {ok ? 'Everything is working' : `${problems.length} thing${problems.length === 1 ? ' needs' : 's need'} attention`}
        </div>
        <p className={`text-sm mt-1 ${ok ? 'text-emerald-700' : 'text-amber-800'}`}>
          {ok ? 'Nothing to do.' : 'Each item below says what to do. Commands go in the server’s terminal; if you can’t do that, send this page to whoever looks after the server.'}
        </p>
      </div>

      <Card padded={false}>
        <ul>
          {checks.map((c) => (
            <li key={c.key} className="flex items-start gap-4 px-5 py-4 border-b border-[#F3F4F8] last:border-0">
              <span aria-hidden className={`mt-0.5 w-6 h-6 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 ${c.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}>{c.ok ? '✓' : '!'}</span>
              <div className="min-w-0 font-body">
                <div className="font-semibold text-gray-900 text-sm">{c.label} <span className="sr-only">{c.ok ? 'OK' : 'needs attention'}</span></div>
                <div className="text-sm text-gray-600">{c.detail}</div>
                {c.action && <div className={`text-sm mt-1 ${c.ok ? 'text-gray-500' : 'text-amber-900 font-medium'}`}>{c.action}</div>}
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <PlatformAiKey onChanged={status.reload} />
    </div>
  );
}

interface PlatformAi { hasStoredPlatformApiKey: boolean; hasEnvironmentApiKey: boolean; ai: Omit<AiStatus, 'markingEnabled'> }

// Design preview sample data, same shape as GET /api/platform/ai.
const sampleAi: PlatformAi = {
  hasStoredPlatformApiKey: true,
  hasEnvironmentApiKey: false,
  ai: { mode: 'claude', model: 'claude-opus-5-5', label: 'Claude (claude-opus-5-5)', keySource: 'kanavoogle' },
};

/** Kanavoogle's Anthropic API key: every school uses it unless the school adds its own. */
function PlatformAiKey({ onChanged }: { onChanged: () => void }) {
  const info = useApiData('/platform/ai', sampleAi);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  if (!info.ready) return null;
  const { hasStoredPlatformApiKey: stored, hasEnvironmentApiKey: fromServer } = info.data;

  const send = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await apiSend('PUT', '/platform/ai', body);
      setKey('');
      setMessage({ tone: 'green', text: done });
      info.reload();
      onChanged();
    } catch (err) {
      setMessage({ tone: 'red', text: err instanceof ApiRequestError ? err.message : 'That didn’t work' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mt-6">
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <h2 className="font-display font-semibold text-gray-900">AI assistant: Kanavoogle&apos;s Anthropic API key</h2>
        {stored ? <Badge tone="purple">Key saved</Badge> : fromServer ? <Badge tone="purple">Using the server&apos;s key</Badge> : <Badge>No key</Badge>}
      </div>
      <p className="text-sm text-gray-500 font-body mb-4">
        Every school uses this key unless its administrator adds the school&apos;s own in School Settings. Without any key, the AI buttons stay switched off.
        {!stored && fromServer && ' A key was set on the server with sudo dsw set-ai-key; one saved here takes its place.'}
      </p>
      <Field label={stored ? 'Replace the key' : 'Anthropic API key'} hint="From console.anthropic.com → API keys. It is stored encrypted and never shown again.">
        <Input type="password" autoComplete="off" spellCheck={false} placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-2 mt-3">
        <Button busy={busy} disabled={!key.trim()} onClick={() => send({ anthropicApiKey: key.trim() }, 'Saved. Schools without their own key now use it.')}>Save key</Button>
        {stored && (
          <Button
            variant="ghost"
            className="text-red-600"
            onClick={() => window.confirm('Remove Kanavoogle’s key? Schools without their own key lose the AI assistant.') && send({ clearPlatformApiKey: true }, 'Kanavoogle’s key was removed.')}
          >
            Remove key
          </Button>
        )}
      </div>
      {message && <div className="mt-3" aria-live="polite"><Alert tone={message.tone}>{message.text}</Alert></div>}
    </Card>
  );
}
