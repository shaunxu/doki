import type { Run } from '@doki/schema';

export type RunPhase = 'checkout' | 'setup' | 'agent' | 'tests';

/** Progress of `runSuite`. Surfaces render these; core never prints. */
export type RunEvent =
  | { type: 'suite-start'; suite: string; configId: string; total: number }
  | { type: 'run-start'; runId: string; taskId: string; attempt: number; index: number; total: number }
  | { type: 'run-phase'; runId: string; phase: RunPhase }
  | { type: 'run-end'; run: Run; index: number; total: number }
  | { type: 'suite-end'; runs: Run[] };

export type EventSink<E> = (event: E) => void;

/** Calls every sink, isolating them: a throwing listener must not break a long run. */
export function fanOut<E>(...sinks: (EventSink<E> | undefined)[]): EventSink<E> {
  return (event) => {
    for (const sink of sinks) {
      try {
        sink?.(event);
      } catch {
        // ignore listener failures
      }
    }
  };
}
