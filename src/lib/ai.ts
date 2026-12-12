import { useApiData } from './api';

export interface AiStatus {
  mode: 'claude' | 'offline' | 'off';
  model: string | null;
  label: string;
  /** Whose Anthropic key is in use: the school's own, Kanavoogle's, or one set on the server. */
  keySource?: 'school' | 'kanavoogle' | 'server' | null;
  markingEnabled: boolean;
}

/** Whether AI is available here, and in which mode (real Claude, offline demo, or not set up). */
export function useAiStatus() {
  return useApiData<AiStatus>('/ai/status', { mode: 'offline', model: 'offline-demo', label: 'Offline demo (not real AI)', markingEnabled: true });
}

export const AI_OFF_MESSAGE = "AI isn't set up yet. A school administrator can add an Anthropic API key in School Settings, or Kanavoogle can add one for every school.";
