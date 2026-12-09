import type { Page } from '../types';
import { useApiData } from '../lib/api';
import { Alert, Badge, Button, Card, PageHeader, PageStatus } from '../components/ui';

interface Props { setPage: (p: Page) => void; }

interface SchoolCheck {
  slug: string;
  name: string;
  checked: boolean;
  wallets: number;
  problems: number;
  pending: number;
  issues: { walletId: string; problems: string[] }[];
  error?: string;
}
interface LedgerCheck { chain: { ok: boolean; blocks?: number; linksChecked?: number; intact?: boolean; message?: string }; readAs: string; checkedAt: string; schools: SchoolCheck[] }

// Design preview sample data, same shape as GET /api/platform/ledger.
const sample: LedgerCheck = {
  chain: { ok: true, blocks: 214, linksChecked: 20, intact: true },
  readAs: 'KanavoogleMSP',
  checkedAt: '8 Dec 2026, 3:10 pm',
  schools: [
    { slug: 'riverside', name: 'Riverside High School', checked: true, wallets: 412, problems: 0, pending: 0, issues: [] },
    { slug: 'hillcrest', name: 'Hillcrest College', checked: true, wallets: 0, problems: 0, pending: 0, issues: [] },
  ],
};

export default function KanavoogleLedger(_: Props) {
  const check = useApiData('/platform/ledger', sample);
  if (!check.ready) return <PageStatus error={check.error} onRetry={check.reload} />;
  const { chain, schools, checkedAt, readAs } = check.data;
  const problems = schools.reduce((t, s) => t + s.problems + (s.error ? 1 : 0), 0) + (chain.ok && chain.intact === false ? 1 : 0);

  return (
    <div className="p-6 max-w-5xl">
      <PageHeader
        eyebrow="Kanavoogle"
        title="Blockchain check"
        subtitle={`Each school's coins and results compared with Kanavoogle's own copy of the ledger (${readAs}). Checked ${checkedAt}.`}
        actions={<Button variant="secondary" onClick={check.reload}>Check again</Button>}
      />

      {!chain.ok ? (
        <div className="mb-6"><Alert>The blockchain isn't answering: {chain.message} On the server, run: sudo dsw restart</Alert></div>
      ) : (
        <div className={`mb-6 rounded-2xl border p-5 font-body ${problems ? 'bg-red-50 border-red-100' : 'bg-emerald-50 border-emerald-100'}`}>
          <div className={`font-display font-semibold text-lg ${problems ? 'text-red-800' : 'text-emerald-800'}`}>
            {problems ? `${problems} problem${problems === 1 ? '' : 's'} found` : 'Every school matches the blockchain'}
          </div>
          <p className={`text-sm mt-1 ${problems ? 'text-red-700' : 'text-emerald-700'}`}>
            {chain.intact === false
              ? 'The newest blocks don\'t link up: a block doesn\'t match the fingerprint stored in the block after it. Compare the peers\' copies before issuing more coins.'
              : problems
                ? 'A result that no longer matches its fingerprint was changed after its coins were recorded. Open the school to look into it.'
                : `${chain.blocks} blocks; the newest ${chain.linksChecked} link correctly. Coin balances and result fingerprints agree for every student.`}
          </p>
        </div>
      )}

      <Card padded={false}>
        <table className="w-full text-sm font-body">
          <thead>
            <tr className="text-left text-xs text-gray-400 uppercase tracking-wider border-b border-[#E8EAF0]">
              <th className="px-4 py-3">School</th>
              <th className="px-4 py-3">Wallets checked</th>
              <th className="px-4 py-3">Result</th>
            </tr>
          </thead>
          <tbody>
            {schools.map((s) => (
              <tr key={s.slug} className="border-b border-[#F3F4F8] last:border-0 align-top">
                <td className="px-4 py-3 font-semibold text-gray-900">{s.name}</td>
                <td className="px-4 py-3 text-gray-700">{s.checked ? s.wallets : '-'}</td>
                <td className="px-4 py-3">
                  {s.error ? <Badge tone="red">Couldn't check: {s.error}</Badge>
                    : !s.checked ? <Badge>Not checked</Badge>
                    : s.problems ? <Badge tone="red">{s.problems} problem{s.problems === 1 ? '' : 's'}</Badge>
                    : <Badge tone="green">✓ Matches</Badge>}
                  {s.pending > 0 && <span className="ml-2"><Badge tone="amber">{s.pending} waiting to sync</Badge></span>}
                  {s.issues.map((i) => (
                    <div key={i.walletId} className="mt-2 text-xs text-red-700">
                      <span className="font-mono">{i.walletId}</span>: {i.problems.join('; ')}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
