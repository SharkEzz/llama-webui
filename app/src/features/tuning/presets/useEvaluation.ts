import type { PresetEvaluation } from '@llama-webui/shared';
import { useEffect, useState } from 'react';
import { call, errorMessage } from '@/lib/api';
import { useTuning } from '@/lib/tuning';

const DELAY_MS = 300;

interface Evaluated {
  readonly evaluation: PresetEvaluation | null;
  readonly evaluating: boolean;
  readonly error: string | null;
  /** The source `evaluation` is of: the draft it was asked for, possibly changed since. */
  readonly source: string | null;
}
const IDLE: Evaluated = { evaluation: null, evaluating: false, error: null, source: null };

/**
 * A source evaluated on this machine and the Tuning page's model (its projector, its draft model and its pins), 300 ms
 * after its last change. A request a newer one replaced is aborted and never sets the state; null without a model.
 */
export function useEvaluation({ source, held }: { readonly source: string; readonly held: boolean }): Evaluated {
  const modelPath = useTuning((s) => s.modelPath);
  const mmprojPath = useTuning((s) => s.mmprojPath);
  const draftPath = useTuning((s) => s.draftPath);
  const pinned = useTuning((s) => s.pinned);
  const [state, setState] = useState<Evaluated>(IDLE);

  useEffect(() => {
    if (!modelPath) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setState((s) => ({ ...s, evaluating: true }));
      call((api) => api.presets.evaluate({ payload: { source, held, modelPath, mmprojPath, draftPath, pinned } }), {
        signal: controller.signal,
      }).then(
        (evaluation) => {
          if (!controller.signal.aborted) setState({ evaluation, evaluating: false, error: null, source });
        },
        (e: unknown) => {
          if (!controller.signal.aborted) {
            setState({ evaluation: null, evaluating: false, error: errorMessage(e), source: null });
          }
        },
      );
    }, DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [source, held, modelPath, mmprojPath, draftPath, pinned]);

  return modelPath ? state : IDLE;
}
