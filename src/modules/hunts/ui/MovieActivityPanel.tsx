import { useEffect, useRef, useState } from 'react';
import { runMovieActivity, type MovieActivityState } from '../api/movieActivitiesApi';

interface Props {
  taskId: string;
  onClose: (completed?: boolean) => void;
}

export function MovieActivityPanel({ taskId, onClose }: Props) {
  const [activity, setActivity] = useState<MovieActivityState>();
  const [answers, setAnswers] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const request = useRef(false);
  const live = useRef(false);
  const attempt = useRef<string | undefined>(undefined);
  const playbackStarted = useRef(false);
  const creditedPosition = useRef(0);

  useEffect(() => {
    live.current = true;
    void runMovieActivity(taskId, 'open').then(result => {
      if (live.current) setActivity(result);
    }).catch((problem: Error) => {
      if (live.current) setError(problem.message);
    });
    return () => { live.current = false; };
  }, [taskId]);

  useEffect(() => {
    if (activity?.kind !== 'trailer_watch' || activity.completed) return;
    const timer = window.setInterval(() => {
      const player = video.current;
      if (!player || player.seeking || document.hidden || !playbackStarted.current
          || (player.paused && !player.ended) || (player.ended && player.currentTime <= creditedPosition.current)
          || request.current) return;
      request.current = true;
      void runMovieActivity(taskId, 'tick', { position: Math.round(player.currentTime * 1000) / 1000 })
        .then(async result => {
          if (!live.current) return;
          if (result.position != null) creditedPosition.current = result.position;
          if (result.resync) {
            player.currentTime = result.position ?? 0;
            await runMovieActivity(taskId, 'start');
          }
          if (!live.current) return;
          setActivity(previous => ({ ...previous, ...result }));
          if (result.completed) player.pause();
        })
        .catch((problem: Error) => {
          if (live.current) {
            setError(problem.message);
            player.pause();
          }
        }).finally(() => { request.current = false; });
    }, 4000);
    return () => window.clearInterval(timer);
  }, [taskId, activity?.kind, activity?.completed]);

  async function startPlayback() {
    if (request.current) return;
    request.current = true;
    playbackStarted.current = false;
    try {
      const state = await runMovieActivity(taskId, 'start');
      if (!live.current || !video.current) return;
      video.current.currentTime = state.position ?? 0;
      creditedPosition.current = state.position ?? 0;
      playbackStarted.current = true;
      setError('');
    } catch (problem) {
      video.current?.pause();
      if (live.current) setError(problem instanceof Error ? problem.message : 'Unable to start playback.');
    } finally {
      request.current = false;
    }
  }

  async function submitQuiz() {
    if (request.current) return;
    request.current = true;
    setSubmitting(true);
    setError('');
    attempt.current ??= crypto.randomUUID();
    try {
      const result = await runMovieActivity(taskId, 'submit', { answers, attempt_id: attempt.current });
      if (live.current) setActivity(previous => ({ ...previous, ...result }));
      attempt.current = undefined;
    } catch (problem) {
      if (live.current) setError(problem instanceof Error ? problem.message : 'Unable to submit the quiz.');
    } finally {
      request.current = false;
      if (live.current) setSubmitting(false);
    }
  }

  const questionCount = activity?.questions?.length ?? 0;
  const allAnswered = Array.from({ length: questionCount }, (_, index) => Number.isInteger(answers[index])).every(Boolean);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/75 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="movie-activity-title"
        className="w-full max-w-lg rounded-2xl bg-bg-secondary p-5 text-text-primary">
        <header className="flex items-center justify-between gap-3">
          <h2 id="movie-activity-title" className="text-lg font-semibold">{activity?.title ?? 'Movie activity'}</h2>
          <button type="button" className="rounded px-3 py-2" onClick={() => onClose(activity?.completed)}>Close</button>
        </header>
        {error && <p role="alert" className="my-3 text-sm text-orange-200">{error}</p>}
        {!activity && !error && <p role="status">Loading activity…</p>}
        {activity?.completed && <p role="status" className="my-4 font-semibold text-emerald-300">Task complete. Your campaign progress has been updated.</p>}
        {activity?.kind === 'trailer_watch' && !activity.completed && (
          <div className="mt-3 space-y-2">
            <video ref={video} controls playsInline preload="metadata" className="w-full rounded-xl"
              aria-label="Campaign trailer" src={activity.videoUrl} onPlay={() => void startPlayback()}
              onRateChange={event => { if (event.currentTarget.playbackRate !== 1) event.currentTarget.playbackRate = 1; }} />
            <p role="status" className="text-sm">{Math.floor(activity.watched ?? 0)} of {activity.threshold} seconds credited</p>
          </div>
        )}
        {activity?.kind === 'movie_quiz' && !activity.completed && (
          <form className="my-3 space-y-4" onSubmit={event => { event.preventDefault(); void submitQuiz(); }}>
            {activity.questions?.map((question, index) => (
              <fieldset key={index} disabled={submitting || !activity.attemptsLeft} className="space-y-2">
                <legend className="font-medium">{question.prompt}</legend>
                {question.options.map((option, optionIndex) => (
                  <label key={optionIndex} className="flex gap-2 text-sm">
                    <input type="radio" name={'question-' + index} checked={answers[index] === optionIndex}
                      onChange={() => { attempt.current = undefined; setAnswers(old => Object.assign([...old], { [index]: optionIndex })); }} />
                    {option}
                  </label>
                ))}
              </fieldset>
            ))}
            <p role="status" className="text-sm">{activity.score != null ? `Score ${activity.score}/${questionCount}. ` : ''}Attempts left {activity.attemptsLeft}</p>
            <button className="rounded bg-accent px-4 py-2 text-white disabled:opacity-50"
              disabled={!questionCount || !allAnswered || submitting || !activity.attemptsLeft}>Submit answers</button>
          </form>
        )}
      </section>
    </div>
  );
}
