import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { useOnScreen, usePrefersReducedMotion } from '../useSimulation';

/** The 27B profile's arguments, before the line being typed. */
const BASE = ['-c 32768', '-ngl 99', '-dev CUDA0,CUDA1', '-ts 51,58', '-sm layer', '--spec-type draft-mtp'];

/** Suggestions and help as the app derives them from `llama-server --help` (testdata/llama-server-help.txt). */
const FLAGS: Record<string, { value: string; help: string }> = {
  '--fim-qwen-1.5b-default': {
    value: '',
    help: 'use default Qwen 2.5 Coder 1.5B (note: can download weights from the internet)',
  },
  '--fim-qwen-3b-default': {
    value: '',
    help: 'use default Qwen 2.5 Coder 3B (note: can download weights from the internet)',
  },
  '--flash-attn': { value: '[on|off|auto]', help: "set Flash Attention use ('on', 'off', or 'auto', default: 'auto')" },
};

interface Step {
  /** Delay before this step, in ms. */
  wait: number;
  line: string;
  suggestions?: string[];
  active?: number;
}

const ALL = Object.keys(FLAGS);
const STEPS: Step[] = [
  { wait: 900, line: '' },
  { wait: 140, line: '-' },
  { wait: 140, line: '--' },
  { wait: 160, line: '--f', suggestions: ALL },
  { wait: 900, line: '--fl', suggestions: ['--flash-attn'] },
  { wait: 500, line: '--fl', suggestions: ['--flash-attn'], active: 0 },
  { wait: 1100, line: '--flash-attn ' },
  { wait: 450, line: '--flash-attn o' },
  { wait: 140, line: '--flash-attn on' },
];
/** Shown while still: the moment with the most to see (a flag picked with ↓, its help beside the list). */
const STILL = 5;
const HOLD_MS = 4000;

/** Syntax colors of the app's editor (app/src/components/args/argsCode.ts): known flags blue, unknown amber. */
function Line({ text }: { text: string }) {
  return text.split(/(\s+)/).map((tok, i) => {
    const key = `${i}-${tok}`;
    if (!tok.startsWith('-') || tok.length < 2 || /^-\d/.test(tok)) return <span key={key}>{tok}</span>;
    const known = tok in FLAGS || BASE.some((l) => l.startsWith(`${tok} `));
    return (
      <span
        key={key}
        className={known ? 'text-tone-blue' : 'text-tone-amber underline decoration-warning decoration-wavy'}
      >
        {tok}
      </span>
    );
  });
}

/**
 * The profile editor's argument field typing `--fl`, picking the suggestion with ↓ (its help beside the list) and
 * accepting it, looped while on screen. Purely an
 * illustration: hidden from assistive technologies, which get the card's text.
 */
export function ArgsEditorDemo() {
  const reduced = usePrefersReducedMotion();
  const [ref, onScreen] = useOnScreen<HTMLDivElement>();
  const [index, setIndex] = useState(STILL);
  const playing = onScreen && !reduced;

  useEffect(() => {
    if (!playing) return;
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      setIndex(i);
      const wait = i === STEPS.length - 1 ? HOLD_MS : STEPS[i + 1]!.wait;
      i = (i + 1) % STEPS.length;
      timer = setTimeout(next, wait);
    };
    timer = setTimeout(next, STEPS[0]!.wait);
    return () => clearTimeout(timer);
  }, [playing]);

  const step = STEPS[playing ? index : STILL]!;

  return (
    <div ref={ref} className="mx-6 mb-6" aria-hidden="true">
      <p className="mb-2 text-sm font-medium">llama-server arguments</p>
      <div className="relative">
        <div className="min-h-72 rounded-xl border border-ring bg-well px-3.5 py-3 font-mono text-sm leading-6 ring-3 ring-ring/25">
          {BASE.map((l) => (
            <div key={l}>
              <Line text={l} />
            </div>
          ))}
          <div>
            <Line text={step.line} />
            <span className="ml-px inline-block h-4 w-px translate-y-0.5 bg-foreground motion-safe:animate-pulse" />
          </div>
        </div>
        {step.suggestions && (
          // At the cursor, as CodeMirror places it: under the line, from the start of the word
          <div
            className="absolute left-2.5 z-10 flex items-start gap-1"
            style={{ top: `calc(0.75rem + ${BASE.length + 1} * 1.5rem + 0.125rem)` }}
          >
            <ul className="min-w-56 rounded-lg border border-border bg-popover p-1 shadow-surface inset-shadow-highlight backdrop-blur-(--surface-blur)">
              {step.suggestions.map((name, i) => (
                <li
                  key={name}
                  className={cn(
                    'rounded-sm px-2 py-0.5 font-mono text-xs leading-5',
                    i === step.active && 'bg-accent text-accent-foreground',
                  )}
                >
                  {name}
                  {FLAGS[name]?.value && <span className="ml-3 text-muted-foreground">{FLAGS[name].value}</span>}
                </li>
              ))}
            </ul>
            {step.active !== undefined && step.suggestions[step.active] && (
              <p className="max-w-64 rounded-lg border border-border bg-popover px-2 py-1.5 text-xs text-popover-foreground shadow-surface inset-shadow-highlight backdrop-blur-(--surface-blur)">
                {FLAGS[step.suggestions[step.active]!]?.help}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
