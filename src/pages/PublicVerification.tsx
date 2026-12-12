import { useEffect, useState } from 'react';
import type { Page } from '../types';
import DataSourceBadge from '../components/DataSourceBadge';
import { apiGetShared, isPreviewMode, type DataSource } from '../lib/api';

interface Props { setPage: (p: Page) => void; }

const walletData = {
  name: 'Jordan Smith',
  id: 'DSW-2024-JS-1147',
  school: 'Northview Secondary School',
  grade: 'Grade 11',
  issued: 'October 16, 2024',
  verified: true,
  skills: [
    { name: 'Analytical Thinking', level: 4, score: 78, badge: '🔍' },
    { name: 'Research', level: 3, score: 65, badge: '📚' },
    { name: 'Critical Thinking', level: 4, score: 82, badge: '🧠' },
    { name: 'Creativity', level: 3, score: 71, badge: '🎨' },
    { name: 'Decision-Making', level: 3, score: 59, badge: '⚖️' },
    { name: 'Collaboration', level: 4, score: 88, badge: '🤝' },
    { name: 'Adaptability', level: 3, score: 74, badge: '🌱' },
  ],
  achievements: [
    { title: 'Research Pioneer', badge: '🔬' },
    { title: 'Critical Mind', badge: '🧠' },
    { title: 'Team Player', badge: '🤝' },
  ],
};

type Credential = typeof walletData;

/** GET /api/verify/:code */
interface VerifyResponse {
  credential: Omit<Credential, 'skills' | 'achievements'> & {
    expires: string | null;
    skills: { key: string; name: string; level: number; score: number; coins: number }[];
    achievements: { code: string; title: string }[];
  };
  ledger: {
    reachable: boolean;
    verified: boolean;
    transactions?: number;
    pending?: number;
    assessmentsChecked?: number;
    evidenceMismatches?: number;
    balanceMismatches?: string[];
    message?: string;
  };
  /** The credential signed with the student's wallet key (Ed25519). */
  signature: Signature | null;
}

interface Signature { algorithm: 'Ed25519'; publicKey: string; fingerprint: string; statement: string; value: string }
type SignatureCheck = { state: 'valid' | 'invalid' | 'unsupported' | 'missing'; fingerprint?: string; statement?: string };

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/**
 * Checks the signature here in the browser, with the public key that came with it,
 * and that the signed statement says the same as what's shown.
 */
async function checkSignature(signature: Signature | null, credential: VerifyResponse['credential']): Promise<SignatureCheck> {
  if (!signature) return { state: 'missing' };
  const base = { fingerprint: signature.fingerprint, statement: signature.statement };
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('spki', fromBase64(signature.publicKey), { name: 'Ed25519' }, false, ['verify']);
  } catch (error) {
    return { ...base, state: (error as Error).name === 'NotSupportedError' || !crypto?.subtle ? 'unsupported' : 'invalid' };
  }
  try {
    const ok = await crypto.subtle.verify({ name: 'Ed25519' }, key, fromBase64(signature.value), new TextEncoder().encode(signature.statement));
    const signed = JSON.parse(signature.statement) as { walletId: string; skills: { skill: string; score: number; coins: number }[] };
    const same =
      signed.walletId === credential.id &&
      signed.skills.length === credential.skills.length &&
      credential.skills.every((s) => signed.skills.some((x) => x.skill === s.key && x.score === s.score && x.coins === s.coins));
    return { ...base, state: ok && same ? 'valid' : 'invalid' };
  } catch {
    return { ...base, state: 'invalid' };
  }
}

const SIGNATURE_TEXT: Record<SignatureCheck['state'], string> = {
  valid: 'Signed with the student’s wallet key, and the signature was checked in your browser.',
  invalid: 'The signature doesn’t match what is shown. Don’t rely on this credential.',
  unsupported: 'Your browser can’t check Ed25519 signatures. The blockchain check still applies; a current Chrome, Edge, Firefox or Safari can check it.',
  missing: 'This credential came without a signature. The blockchain check still applies.',
};

const SKILL_BADGE: Record<string, string> = Object.fromEntries(walletData.skills.map((s) => [s.name, s.badge]));
const ACHIEVEMENT_BADGE: Record<string, string> = {
  ...Object.fromEntries(walletData.achievements.map((a) => [a.title, a.badge])),
  'First Assessment': '🌟',
};

/** One sentence on what the blockchain check found. */
function ledgerSummary(ledger: VerifyResponse['ledger']): string {
  if (!ledger.reachable) return `The blockchain network couldn't be reached, so this credential can't be confirmed right now.`;
  if (ledger.verified) {
    return `Checked against the Hyperledger Fabric ledger just now: ${ledger.transactions} skill-coin transactions found, and ${ledger.assessmentsChecked} assessment results still match their recorded fingerprints.`;
  }
  return [
    ledger.evidenceMismatches ? `${ledger.evidenceMismatches} assessment result(s) were changed after they were recorded on the blockchain` : '',
    ledger.pending ? `${ledger.pending} coin(s) are not on the blockchain yet` : '',
    ledger.balanceMismatches?.length ? `balances differ from the ledger for ${ledger.balanceMismatches.join(', ')}` : '',
  ].filter(Boolean).join('; ') + '.';
}

const initialsOf = (name: string) => name.split(' ').map((n) => n[0]).join('');

export default function PublicVerification({ setPage }: Props) {
  const [verifyCode, setVerifyCode] = useState('');
  // The design preview shows a sample credential; production shows nothing until a code is checked.
  const [card, setCard] = useState<Credential | null>(isPreviewMode() ? walletData : null);
  const [ledger, setLedger] = useState<VerifyResponse['ledger'] | null>(null);
  const [outcome, setOutcome] = useState<null | 'verified' | 'unverified' | 'not-found' | 'offline'>(null);
  const [message, setMessage] = useState('');
  const [source, setSource] = useState<DataSource | null>(null);
  const [checking, setChecking] = useState(false);
  const [signature, setSignature] = useState<SignatureCheck | null>(null);

  const verify = async (input: string) => {
    const code = input.trim();
    if (!code) return;
    setChecking(true);
    const result = await apiGetShared<VerifyResponse>(`/verify/${encodeURIComponent(code)}`);
    setChecking(false);
    if (result.kind === 'ok') {
      const { credential, ledger } = result.data;
      const signed = await checkSignature(result.data.signature, credential);
      setSignature(signed);
      setCard({
        ...credential,
        skills: credential.skills.map((s) => ({ name: s.name, level: s.level, score: s.score, badge: SKILL_BADGE[s.name] ?? '⭐' })),
        achievements: credential.achievements.map((a) => ({ title: a.title, badge: ACHIEVEMENT_BADGE[a.title] ?? '🏅' })),
      });
      setLedger(ledger);
      setOutcome(credential.verified && signed.state !== 'invalid' ? 'verified' : 'unverified');
      setSource('live');
    } else if (result.kind === 'error') {
      setSignature(null);
      setCard(null);
      setLedger(null);
      setOutcome('not-found');
      setMessage(result.error.message);
      setSource('live');
    } else if (isPreviewMode()) {
      // Design preview only: shows the sample credential.
      setCard(walletData);
      setLedger(null);
      setOutcome(code.length > 3 ? 'verified' : 'not-found');
      setMessage('Please check the ID and try again');
      setSource('demo');
    } else {
      setCard(null);
      setLedger(null);
      setOutcome('offline');
      setMessage('The verification service can’t be reached right now. Please try again in a few minutes.');
      setSource(null);
    }
  };
  const handleVerify = () => verify(verifyCode);

  // Shared links look like /verify/K7Q2-M9XD-4PLA (or ?code=...). Check them straight away.
  useEffect(() => {
    const fromPath = window.location.pathname.match(/^\/verify\/([A-Za-z0-9-]+)/)?.[1];
    const code = fromPath ?? new URLSearchParams(window.location.search).get('code');
    if (code) {
      setVerifyCode(code);
      verify(code);
    }
  }, []);

  return (
    <div className="min-h-screen bg-[#F8F9FC]">
      <div className="bg-white border-b border-[#E8EAF0] px-8 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-500 to-purple-700 flex items-center justify-center text-sm font-bold text-white">
            W
          </div>
          <div>
            <div className="font-display font-700 text-gray-900 leading-tight">Digital Skills Wallet</div>
            <div className="text-xs text-gray-400 font-body">Public Verification Portal</div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 text-xs text-emerald-600 font-body">
            <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
            Secure · Verified
          </div>
          <button
            onClick={() => setPage('login')}
            className="text-sm text-gray-500 hover:text-gray-800 font-body px-3 py-1.5 rounded-lg hover:bg-gray-50 transition-colors"
          >
            {isPreviewMode() ? '← Back' : 'Sign In →'}
          </button>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-6 py-10">
        <div className="text-center mb-10">
          <div className="inline-flex items-center gap-2 bg-emerald-50 border border-emerald-100 rounded-full px-4 py-1.5 text-sm text-emerald-700 font-body mb-4">
            🔒 Checked against the blockchain
          </div>
          <h1 className="font-display font-800 text-3xl text-gray-900 mb-3">Verify a Digital Skills Credential</h1>
          <p className="text-gray-500 font-body text-base max-w-lg mx-auto">
            Enter the code from a link a student shared with you. You will see the skills they chose to share, checked against the school’s blockchain record.
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#E8EAF0] shadow-sm p-6 mb-8 max-w-xl mx-auto">
          <div className="flex gap-3">
            <input
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleVerify()}
              placeholder="Enter verification code (e.g. K7Q2-M9XD-4PLA)"
              className="flex-1 px-4 py-3 rounded-xl border border-[#E8EAF0] text-sm font-mono text-gray-800 placeholder-gray-300 focus:outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-50 bg-gray-50 focus:bg-white transition-all"
            />
            <button
              onClick={handleVerify}
              disabled={checking}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-5 py-3 rounded-xl text-sm font-semibold font-body transition-all"
            >
              {checking ? 'Checking…' : 'Verify'}
            </button>
          </div>
          {source && (
            <div className="mt-3 flex justify-end">
              <DataSourceBadge source={source} />
            </div>
          )}
          {outcome && (
            <div className={`mt-3 flex items-start gap-3 px-4 py-3 rounded-xl ${
              outcome === 'verified' ? 'bg-emerald-50 border border-emerald-200' : outcome === 'unverified' ? 'bg-yellow-50 border border-yellow-200' : 'bg-red-50 border border-red-200'
            }`}>
              <span className="text-xl">{outcome === 'verified' ? '✅' : outcome === 'unverified' ? '⚠️' : '❌'}</span>
              <div>
                <div className={`text-sm font-semibold font-body ${outcome === 'verified' ? 'text-emerald-800' : outcome === 'unverified' ? 'text-yellow-800' : 'text-red-800'}`}>
                  {outcome === 'verified' ? 'Credential Verified' : outcome === 'unverified' ? 'Credential Could Not Be Verified' : outcome === 'offline' ? 'Service unavailable' : 'Credential Not Found'}
                </div>
                <div className={`text-xs font-body ${outcome === 'verified' ? 'text-emerald-600' : outcome === 'unverified' ? 'text-yellow-700' : 'text-red-600'}`}>
                  {ledger
                    ? ledgerSummary(ledger)
                    : outcome === 'verified'
                      ? `This credential is authentic and current as of ${new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}`
                      : message}
                </div>
                {signature && (
                  <div className={`text-xs font-body mt-1 ${signature.state === 'valid' ? 'text-emerald-700' : signature.state === 'invalid' ? 'text-red-700 font-semibold' : 'text-gray-600'}`}>
                    {signature.state === 'valid' ? '✓ ' : signature.state === 'invalid' ? '✗ ' : ''}{SIGNATURE_TEXT[signature.state]}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* `walletData` is the credential being shown: the sample one, or the live one after a check. */}
        {card && (() => { const walletData = card; return (
        <div className="bg-white rounded-2xl border border-[#E8EAF0] shadow-sm overflow-hidden">
          <div className="bg-gradient-to-r from-[#1A1B2E] to-[#252641] px-8 py-6 flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 rounded-xl bg-gradient-to-br from-purple-400 to-pink-400 flex items-center justify-center text-2xl font-bold text-white shadow-lg">
                {initialsOf(walletData.name)}
              </div>
              <div>
                <div className="font-display font-700 text-white text-xl">{walletData.name}</div>
                <div className="text-white/60 text-sm font-body">{walletData.school} · {walletData.grade}</div>
                <div className="font-mono text-orange-400 text-xs mt-1">{walletData.id}</div>
              </div>
            </div>
            <div className="text-right">
              {walletData.verified && (
                <div className="flex items-center gap-2 bg-emerald-500/20 border border-emerald-500/30 rounded-full px-3 py-1.5 mb-2">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" className="text-emerald-400">
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                    <polyline points="22 4 12 14.01 9 11.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                  </svg>
                  <span className="text-emerald-400 text-xs font-body font-600">Verified</span>
                </div>
              )}
              <div className="text-white/40 text-xs font-body">Issued {walletData.issued}</div>
            </div>
          </div>

          <div className="p-8">
            <h2 className="font-display font-600 text-gray-900 mb-6 flex items-center gap-2">
              Verified Skills
              <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-body">
                {walletData.skills.length} domains
              </span>
            </h2>
            <div className="grid grid-cols-4 gap-4 mb-8">
              {walletData.skills.map((s) => (
                <div key={s.name} className="bg-gray-50 border border-[#F0F2F7] rounded-xl p-4 text-center">
                  <div className="text-2xl mb-2">{s.badge}</div>
                  <div className="text-xs font-body font-600 text-gray-700 mb-1">{s.name}</div>
                  <div className="font-display font-700 text-xl text-gray-900">{s.score}%</div>
                  <div className="flex justify-center gap-1 mt-2">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <div
                        key={i}
                        className={`w-3 h-1.5 rounded-full ${i < s.level ? 'bg-orange-500' : 'bg-gray-200'}`}
                      ></div>
                    ))}
                  </div>
                  <div className="text-[10px] text-gray-400 font-mono mt-1">Level {s.level}/5</div>
                </div>
              ))}
            </div>

            {walletData.achievements.length > 0 && (
              <>
              <h2 className="font-display font-600 text-gray-900 mb-4">Verified Achievements</h2>
              <div className="flex flex-wrap gap-3 mb-6">
                {walletData.achievements.map((a) => (
                  <div key={a.title} className="flex items-center gap-2 bg-purple-50 border border-purple-100 rounded-full px-3 py-1.5">
                    <span>{a.badge}</span>
                    <span className="text-xs font-body font-600 text-purple-700">{a.title}</span>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" className="text-blue-500">
                      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                      <polyline points="22 4 12 14.01 9 11.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                    </svg>
                  </div>
                ))}
              </div>
              </>
            )}

            {signature?.statement && (
              <details className="mb-4 text-xs font-body text-gray-500">
                <summary className="cursor-pointer select-none">Signature details</summary>
                <p className="mt-2">
                  Ed25519 signature by the student&apos;s wallet key, fingerprint <span className="font-mono text-gray-700">{signature.fingerprint}</span>. The school, Kanavoogle and the
                  blockchain each use their own keys; this one only signs what the student shares.
                </p>
                <pre className="mt-2 p-3 rounded-lg bg-gray-50 border border-[#F0F2F7] whitespace-pre-wrap break-all font-mono text-[11px] text-gray-700">{signature.statement}</pre>
              </details>
            )}

            <div className="border-t border-[#F0F2F7] pt-4 flex items-center justify-between text-xs text-gray-400 font-body">
              <span>Issued by {walletData.school} · Digital Skills Wallet</span>
              <span className="font-mono">
                {ledger?.reachable ? `⛓ Hyperledger Fabric · ${ledger.transactions} transactions checked` : isPreviewMode() ? 'Hash: 0x9f2a...4c71' : 'Blockchain check unavailable right now'}
              </span>
            </div>
          </div>
        </div>
        ); })()}
      </div>
    </div>
  );
}
