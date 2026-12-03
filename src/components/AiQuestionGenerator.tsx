import { useEffect, useRef, useState } from 'react';
import { apiGet, apiSend, ApiRequestError, isPreviewMode } from '../lib/api';
import type { AiStatus } from '../lib/ai';
import { AgentTimeline, AiBadge, Alert, Badge, Button, Field, Input, Modal, Select, SKILL_OPTIONS, Textarea, type AgentStep } from './ui';

interface JobItem {
  id: string;
  prompt: string;
  skillLabel: string;
  complexity: number;
  type: 'multiple_choice' | 'short_response';
  status: string;
  passed: boolean;
  notes: string;
}

interface Job {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  mode: 'claude' | 'offline';
  model: string | null;
  params?: { targets?: { count: number }[] } | null;
  steps: AgentStep[];
  items: JobItem[];
  usage: { inputTokens: number; outputTokens: number };
  error: string | null;
  finishedAt: string | null;
}

const isRunning = (job: Job | null) => !job || job.status === 'running' || job.status === 'queued';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Live view of one AI job. Polls until it finishes. */
export function AgentRun({ jobId, onClose, onReview, onFinished }: { jobId: string; onClose: () => void; onReview: () => void; onFinished?: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const finished = useRef(onFinished);
  finished.current = onFinished;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const result = await apiGet<Job>(`/ai/jobs/${jobId}`);
      if (stopped) return;
      if (result.kind === 'ok') {
        setJob(result.data);
        if (isRunning(result.data)) timer = setTimeout(poll, 1200);
        else finished.current?.();
      } else if (result.kind === 'error') setError(result.error.message);
      else timer = setTimeout(poll, 3000);
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  const running = isRunning(job);
  const queued = job?.items.filter((i) => i.status === 'pending_review') ?? [];
  const drafts = job?.items.filter((i) => i.status !== 'pending_review') ?? [];

  return (
    <Modal
      title={running ? 'Generating questions…' : job?.status === 'failed' ? 'Generation stopped' : queued.length ? 'Questions ready for review' : 'Finished'}
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{running ? 'Run in background' : 'Close'}</Button>
          {!running && queued.length > 0 && <Button accent="emerald" onClick={onReview}>Review {plural(queued.length, 'question')}</Button>}
        </>
      }
    >
      {job?.mode === 'offline' && (
        <div className="mb-4">
          <Alert tone="amber">Offline demo: a scripted stand-in, not a real AI model. Add an API key on the server to use Claude.</Alert>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <p className="text-xs text-gray-500 font-body mb-3">
        One agent writes each question from your approved examples. A second agent checks it, and failed questions get one rewrite. Nothing reaches students until a teacher approves it.
      </p>
      <div className="rounded-xl border border-[#E8EAF0] p-4 max-h-[42vh] overflow-y-auto">
        <AgentTimeline steps={job?.steps ?? []} running={running} />
      </div>
      {job?.status === 'failed' && <div className="mt-4"><Alert>{job.error}</Alert></div>}
      {!running && job && job.items.length > 0 && (
        <div className="mt-4 space-y-2">
          {[...queued, ...drafts].map((item) => (
            <div key={item.id} className="rounded-xl border border-[#E8EAF0] px-4 py-3">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <AiBadge model={job.model} passed={item.status === 'pending_review'} />
                <Badge tone="purple">{item.skillLabel}</Badge>
                <Badge>Complexity {item.complexity}</Badge>
                <Badge>{item.type === 'multiple_choice' ? 'Multiple choice' : 'Short response'}</Badge>
                {item.status !== 'pending_review' && <Badge tone="amber">Kept as draft</Badge>}
              </div>
              <p className="text-sm text-gray-900 font-body">{item.prompt}</p>
              <p className="text-xs text-gray-500 font-body mt-1">{item.notes}</p>
            </div>
          ))}
          {job.mode === 'claude' && job.usage.inputTokens > 0 && (
            <p className="text-[11px] text-gray-400 font-body">Usage: {job.usage.inputTokens.toLocaleString()} input and {job.usage.outputTokens.toLocaleString()} output tokens.</p>
          )}
        </div>
      )}
    </Modal>
  );
}

const DISMISSED_KEY = 'dsw:ai-job-dismissed';
const RECENT_MS = 60 * 60_000;

/**
 * Your latest question-generation job, shown above the question bank so a job
 * running in the background (or just finished) is never out of reach.
 */
export function LatestJobStrip({ refreshKey, onOpen, onReview }: { refreshKey: number; onOpen: (jobId: string) => void; onReview: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(DISMISSED_KEY);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (isPreviewMode()) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const result = await apiGet<{ jobs: Job[] }>('/ai/jobs?limit=1');
      if (stopped || result.kind !== 'ok') return;
      const latest = result.data.jobs[0] ?? null;
      setJob(latest);
      if (latest && isRunning(latest)) timer = setTimeout(load, 3000);
    };
    load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [refreshKey]);

  if (!job || job.id === dismissed) return null;
  const recent = job.finishedAt && Date.now() - new Date(job.finishedAt).getTime() < RECENT_MS;
  const waiting = job.items.filter((i) => i.status === 'pending_review').length;
  if (!isRunning(job) && (!recent || (job.status === 'succeeded' && waiting === 0))) return null;

  const dismiss = () => {
    setDismissed(job.id);
    try {
      sessionStorage.setItem(DISMISSED_KEY, job.id);
    } catch {
      // Private browsing: it stays dismissed until the page reloads.
    }
  };
  const total = job.params?.targets?.reduce((n, t) => n + t.count, 0) ?? 0;
  const link = 'text-xs font-semibold text-violet-700 hover:text-violet-900 underline-offset-2 hover:underline';

  if (isRunning(job)) {
    const last = job.steps[job.steps.length - 1]?.text;
    return (
      <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-violet-200 bg-violet-50/60 px-4 py-2.5 font-body">
        <span className="w-3.5 h-3.5 border-2 border-violet-500 border-t-transparent rounded-full animate-spin" aria-hidden />
        <span className="text-sm text-violet-900 font-semibold">✦ Generating {total ? plural(total, 'question') : 'questions'}</span>
        {last && <span className="text-xs text-violet-800/80 truncate min-w-0 flex-1">{last}</span>}
        <button type="button" className={link} onClick={() => onOpen(job.id)}>View progress</button>
      </div>
    );
  }
  if (job.status === 'failed') {
    return (
      <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 font-body">
        <span className="text-sm text-amber-900 flex-1 min-w-0">Question generation stopped: {job.error}</span>
        <button type="button" className={link} onClick={() => onOpen(job.id)}>Details</button>
        <button type="button" className="text-xs text-amber-800 hover:text-amber-950" onClick={dismiss}>Dismiss</button>
      </div>
    );
  }
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-violet-200 bg-violet-50/60 px-4 py-2.5 font-body">
      <span className="text-sm text-violet-900 font-semibold flex-1 min-w-0">✦ {plural(waiting, 'new question')} waiting for review</span>
      <button type="button" className={link} onClick={onReview}>Review</button>
      <button type="button" className="text-xs text-gray-500 hover:text-gray-800" onClick={dismiss}>Dismiss</button>
    </div>
  );
}

/** The request form: what to generate. */
export function GenerateQuestionsModal({ status, subjects, onClose, onStarted }: { status: AiStatus; subjects: string[]; onClose: () => void; onStarted: (jobId: string) => void }) {
  const [form, setForm] = useState({ subject: subjects[0] ?? 'General Capabilities', skills: new Set<string>(['critical-thinking']), complexities: new Set<number>([2, 3]), count: '4', types: 'mixed', yearLevel: '10', topic: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runningJob, setRunningJob] = useState<string | null>(null);
  const toggle = <T,>(set: Set<T>, value: T) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  const start = async () => {
    setBusy(true);
    setError(null);
    setRunningJob(null);
    try {
      const result = await apiSend<{ jobId: string }>('POST', '/ai/item-jobs', {
        subject: form.subject,
        skills: [...form.skills],
        complexities: [...form.complexities],
        count: Number(form.count),
        types: form.types,
        yearLevel: Number(form.yearLevel) || undefined,
        topic: form.topic,
      });
      onStarted(result.jobId);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Could not start generating');
      if (err instanceof ApiRequestError && err.code === 'ai_busy' && typeof err.details.jobId === 'string') setRunningJob(err.details.jobId);
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Generate questions with AI"
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button className="!bg-violet-600 hover:!bg-violet-700" busy={busy} disabled={!form.skills.size || !form.complexities.size || !form.subject.trim()} onClick={start}>
            ✦ Generate {form.count} question{form.count === '1' ? '' : 's'}
          </Button>
        </>
      }
    >
      <div className="grid sm:grid-cols-4 gap-4">
        <Field label="Subject" className="sm:col-span-2">
          <Input list="ai-subjects" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          <datalist id="ai-subjects">{subjects.map((s) => <option key={s} value={s} />)}</datalist>
        </Field>
        <Field label="Year level">
          <Select value={form.yearLevel} onChange={(e) => setForm({ ...form, yearLevel: e.target.value })}>
            {Array.from({ length: 6 }, (_, i) => i + 7).map((y) => <option key={y} value={y}>Year {y}</option>)}
          </Select>
        </Field>
        <Field label="How many">
          <Select value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })}>
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-4">
          <div className="text-xs font-semibold text-gray-700 font-body mb-1.5">Skills</div>
          <div className="flex flex-wrap gap-2">
            {SKILL_OPTIONS.map((s) => (
              <button
                key={s.key}
                type="button"
                aria-pressed={form.skills.has(s.key)}
                onClick={() => setForm({ ...form, skills: toggle(form.skills, s.key) })}
                className={`px-3 py-1.5 rounded-full text-sm font-body border ${form.skills.has(s.key) ? 'bg-violet-600 text-white border-violet-600' : 'bg-white text-gray-600 border-[#E8EAF0] hover:bg-gray-50'}`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <div className="sm:col-span-2">
          <div className="text-xs font-semibold text-gray-700 font-body mb-1.5">Complexity</div>
          <div className="flex gap-2">
            {[1, 2, 3, 4, 5].map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={form.complexities.has(c)}
                title={['', 'Recall', 'Apply', 'Analyse', 'Evaluate', 'Create'][c]}
                onClick={() => setForm({ ...form, complexities: toggle(form.complexities, c) })}
                className={`w-10 h-9 rounded-lg text-sm font-semibold font-body border ${form.complexities.has(c) ? 'bg-violet-600 text-white border-violet-600' : 'bg-white text-gray-600 border-[#E8EAF0] hover:bg-gray-50'}`}
              >
                {c}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-gray-400 font-body mt-1">1 Recall · 2 Apply · 3 Analyse · 4 Evaluate · 5 Create</p>
        </div>
        <Field label="Question types" className="sm:col-span-2">
          <Select value={form.types} onChange={(e) => setForm({ ...form, types: e.target.value })}>
            <option value="mixed">Mostly multiple choice, some written</option>
            <option value="multiple_choice">Multiple choice only</option>
            <option value="short_response">Short response only</option>
          </Select>
        </Field>
        <Field label="Topic or context (optional)" className="sm:col-span-4" hint="e.g. “Ecosystems unit”, “Planning the school fete”. Questions are set in this context.">
          <Textarea rows={2} value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />
        </Field>
        <div className="sm:col-span-4 text-xs text-gray-500 font-body">
          Using <strong>{status.label}</strong>. New questions go to <strong>Needs review</strong> and aren&apos;t used until a teacher approves them.
        </div>
        {error && (
          <div className="sm:col-span-4">
            <Alert tone={runningJob ? 'amber' : 'red'}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{error}</span>
                {runningJob && (
                  <button type="button" className="text-sm font-semibold underline underline-offset-2" onClick={() => onStarted(runningJob)}>
                    View it
                  </button>
                )}
              </div>
            </Alert>
          </div>
        )}
      </div>
    </Modal>
  );
}
