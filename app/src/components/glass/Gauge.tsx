import { TONE_VAR, type Tone } from './tones';

interface GaugeProps {
  /** Null: not reported, shown as “—”. */
  value: number | null;
  max?: number;
  label: string;
  unit?: string;
  size?: number;
  tone?: Tone;
  /** Label under the gauge. Set to false when the label is written beside it (it stays the accessible name). */
  caption?: boolean;
}

const SWEEP = 0.75; // 270° arc

/** 270° circular gauge, open at the bottom, value in the center. */
export function Gauge({ value, max = 100, label, unit = '%', size = 96, tone = 'blue', caption = true }: GaugeProps) {
  const stroke = Math.max(6, Math.round(size / 14));
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const arc = circumference * SWEEP;
  const ratio = max > 0 ? Math.min(1, Math.max(0, (value ?? 0) / max)) : 0;
  const display = value === null ? '—' : Number.isInteger(value) ? value : value.toFixed(1);

  return (
    <figure className="inline-flex shrink-0 flex-col items-center gap-1.5" style={{ width: size }}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="rotate-135"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the gauge is drawn in SVG, a <meter> cannot be
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={value ?? 0}
          aria-valuetext={value === null ? 'not reported' : undefined}
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--border)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${arc} ${circumference}`}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={TONE_VAR[tone]}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${arc} ${circumference}`}
            strokeDashoffset={arc * (1 - ratio)}
            style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)' }}
            opacity={ratio === 0 ? 0 : 1}
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="num leading-none font-medium" style={{ fontSize: size * 0.22 }}>
            {display}
            {unit && value !== null && (
              <span className="ml-0.5 font-sans text-muted-foreground" style={{ fontSize: size * 0.12 }}>
                {unit}
              </span>
            )}
          </span>
        </div>
      </div>
      {caption && <figcaption className="text-xs text-muted-foreground">{label}</figcaption>}
    </figure>
  );
}
