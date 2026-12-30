import { MEMORY_KIND_LABEL, type Phase } from '@llama-webui/shared';
import { Pause, Play } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { fmt, formatInt, formatRate, plural } from '@/lib/format';
import { type Pace, routeOf, type Visit } from './flow';
import { deviceName, layerTitle } from './names';
import { useToken } from './useTokenFlow';

interface FlowBarProps {
  visits: readonly Visit[];
  phase: Phase;
  tps: number | null;
  pace: Pace;
  running: boolean;
  onRun: (running: boolean) => void;
}

/** What the speed of the token on screen stands for. */
function paceText(phase: Phase, tps: number | null, { slowdown }: Pace): string {
  if (phase === 'generating' && tps !== null && slowdown !== null)
    return `${formatRate(tps)} measured: a token every ${fmt(1000 / tps, 1)} ms, shown ${formatInt(slowdown)}× slower.`;
  if (phase === 'prompt') return 'Reading the prompt: a pass carries a batch of tokens, its pace is not measured.';
  return 'Nothing is generated now: an example, at a pace of its own.';
}

/** Devices that work on the same step. */
const together = (devices: readonly string[]): string => devices.map(deviceName).join(' + ');

/** The controls of the token: play, a slider over the steps of the graph, and where it is. */
export function FlowBar({ visits, phase, tps, pace, running, onRun }: FlowBarProps) {
  const id = useId();
  const position = useToken((s) => s.position);
  const at = position === null ? null : Math.min(visits.length - 1, Math.floor(position));
  const visit = at === null ? undefined : visits[at];
  const route = routeOf(visits);
  const where = visit
    ? `${layerTitle(visit.layer)}, ${MEMORY_KIND_LABEL[visit.kind]}, ${together(visit.stops.map((stop) => stop.device))}`
    : 'Not started';

  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button variant="secondary" size="sm" onClick={() => onRun(!running)}>
          {running ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {running ? 'Pause' : 'Follow a token'}
        </Button>
        <h2 id={id} className="sr-only">
          Path of a token
        </h2>
        <input
          type="range"
          aria-label="Step of the graph"
          aria-valuetext={where}
          className="min-w-40 flex-1 accent-primary"
          min={0}
          max={Math.max(0, visits.length - 1)}
          step={1}
          value={at ?? 0}
          onChange={(event) => {
            onRun(false);
            useToken.setState({ position: Number(event.target.value) });
          }}
        />
        <span className="num text-xs text-muted-foreground">
          {at === null ? '—' : formatInt(at + 1)} / {formatInt(visits.length)}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        <span className="text-foreground">{where}.</span> {route.devices.map(together).join(' → ')},{' '}
        {formatInt(route.hops)} {plural(route.hops, 'change')} of device per pass. {paceText(phase, tps, pace)}
      </p>
    </section>
  );
}
