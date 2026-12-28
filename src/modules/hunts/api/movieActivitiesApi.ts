import { supabase } from '@/infrastructure/supabase/client';

export interface MovieActivityState {
  kind?: 'trailer_watch' | 'movie_quiz';
  title?: string;
  completed?: boolean;
  videoUrl?: string;
  threshold?: number;
  position?: number;
  watched?: number;
  resync?: boolean;
  questions?: { prompt: string; options: string[] }[];
  attemptsLeft?: number;
  score?: number;
}

export async function runMovieActivity(
  taskId: string,
  action: 'open' | 'start' | 'tick' | 'submit',
  payload: Record<string, unknown> = {},
): Promise<MovieActivityState> {
  const { data, error } = await supabase.rpc('run_campaign_activity', {
    p_task_id: taskId, p_action: action, p_payload: payload,
  });
  if (error) throw new Error(error.message);
  return data as MovieActivityState;
}
