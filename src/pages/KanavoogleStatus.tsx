import { useState } from 'react';
import type { Page } from '../types';
import { apiSend, ApiRequestError, useApiData } from '../lib/api';
import { Alert, Button, Card, Field, Input, PageHeader, PageStatus } from '../components/ui';

interface Props { setPage: (p: Page) => void; }

interface Check { key: string; label: string; ok: boolean; detail: string; action?: string }
interface Status { ok: boolean; checks: Check[]; schools: { active: number; suspended: number }; version: string }

interface PlatformAiSettings {
  hasPlatformApiKey: boolean;
  hasStoredPlatformApiKey: boolean;
  hasEnvironmentApiKey: boolean;
  ai: {
    mode: string;
    model: string | null;
    label: string;
  };
}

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
  const platformAi = useApiData<PlatformAiSettings>('/platform/ai', {
  hasPlatformApiKey: false,
  hasStoredPlatformApiKey: false,
  hasEnvironmentApiKey: false,
  ai: {
    mode: 'off',
    model: null,
    label: 'Not set up',
  },
});

const [platformApiKey, setPlatformApiKey] = useState('');
const [clearPlatformApiKey, setClearPlatformApiKey] = useState(false);
const [aiSettingsBusy, setAiSettingsBusy] = useState(false);
const [aiSettingsMessage, setAiSettingsMessage] = useState<string | null>(null);
const savePlatformAiSettings = async () => {
  setAiSettingsBusy(true);
  setAiSettingsMessage(null);

  try {
    const result = await apiSend<{
      ok: boolean;
      hasStoredPlatformApiKey: boolean;
      hasEnvironmentApiKey: boolean;
    }>('PUT', '/platform/ai', {
      ...(platformApiKey.trim()
        ? { anthropicApiKey: platformApiKey.trim() }
        : {}),
      ...(clearPlatformApiKey
        ? { clearPlatformApiKey: true }
        : {}),
    });

    setPlatformApiKey('');
    setClearPlatformApiKey(false);
    await platformAi.reload();
    setAiSettingsMessage('Platform AI settings saved.');
  } catch (err) {
    setAiSettingsMessage(
      err instanceof ApiRequestError
        ? err.message
        : 'Could not save platform AI settings',
    );
  } finally {
    setAiSettingsBusy(false);
  }
};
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
            <div className="mt-6">
        <Card>
          <div className="mb-4">
            <h2 className="font-display font-semibold text-lg text-gray-900">
              Platform AI configuration
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              Manage the shared Anthropic API key used by schools configured
              to use platform-managed AI. Kanavoogle pays for this usage.
            </p>
          </div>

          {!platformAi.ready ? (
            <PageStatus error={platformAi.error} onRetry={platformAi.reload} />
          ) : (
            <div className="space-y-4">
              <div className="text-sm text-gray-700 space-y-1">
                <p><strong>AI status:</strong> {platformAi.data.ai.label}</p>
                <p><strong>Stored platform key:</strong> {platformAi.data.hasStoredPlatformApiKey ? 'Configured' : 'Not configured'}</p>
                <p><strong>Environment key:</strong> {platformAi.data.hasEnvironmentApiKey ? 'Configured' : 'Not configured'}</p>
              </div>

              <Field
                label="Shared Anthropic API key"
                hint={platformAi.data.hasStoredPlatformApiKey
                  ? 'A key is saved. Enter a new key only if you want to replace it.'
                  : 'No database key is saved. Enter the shared Anthropic API key here.'}
              >
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={platformApiKey}
                  onChange={(e) => {
                    setPlatformApiKey(e.target.value);
                    setClearPlatformApiKey(false);
                  }}
                  placeholder={platformAi.data.hasStoredPlatformApiKey
                    ? 'Enter a new key to replace it'
                    : 'sk-ant-...'}
                />
              </Field>

              {platformAi.data.hasStoredPlatformApiKey && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-red-600"
                  onClick={() => {
                    setClearPlatformApiKey(true);
                    setPlatformApiKey('');
                  }}
                >
                  Clear saved platform key
                </Button>
              )}

              {clearPlatformApiKey && (
                <Alert tone="amber">
                  The saved platform key will be cleared when you save.
                </Alert>
              )}

              {aiSettingsMessage && (
                <p className="text-sm text-gray-600">{aiSettingsMessage}</p>
              )}

              <Button
                type="button"
                accent="blue"
                busy={aiSettingsBusy}
                onClick={savePlatformAiSettings}
              >
                Save platform AI settings
              </Button>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
