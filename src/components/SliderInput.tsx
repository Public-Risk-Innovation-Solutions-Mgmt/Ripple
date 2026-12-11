import React from 'react';
import { HelpCircle } from 'lucide-react';

interface SliderInputProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  formatValue?: (v: number) => string;
  helpText?: string;
  leftLabel?: string;
  rightLabel?: string;
  valueColor?: string;
  disabled?: boolean;
  /**
   * THE SLIDER'S STOPS, when they are not evenly spaced (ascending): the value
   * snaps to the nearest one, and the arrow, Page and Home/End keys walk them.
   * The input stays in the value's own units from the first stop to the last,
   * so a value set on it directly still lands on a stop. Without stops, the
   * slider moves by `step` from `min` to `max`, as before.
   */
  stops?: readonly number[];
  testId?: string;
}

/** The stop nearest `v` (the lower one on a tie). */
function nearestStop(stops: readonly number[], v: number): number {
  let best = stops[0];
  for (const s of stops) if (Math.abs(s - v) < Math.abs(best - v)) best = s;
  return best;
}

export default function SliderInput({
  label,
  value,
  min,
  max,
  step,
  onChange,
  formatValue,
  helpText,
  leftLabel,
  rightLabel,
  valueColor = 'text-blue-600',
  disabled = false,
  stops,
  testId,
}: SliderInputProps) {
  const stepped = stops && stops.length > 0 ? stops : null;
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!stepped) return;
    const i = stepped.indexOf(nearestStop(stepped, value));
    const to = e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown' ? i - 1
      : e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageUp' ? i + 1
      : e.key === 'Home' ? 0 : e.key === 'End' ? stepped.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = stepped[Math.max(0, Math.min(stepped.length - 1, to))];
    if (next !== value) onChange(next);
  };
  const [showHelp, setShowHelp] = React.useState(false);
  const display = formatValue ? formatValue(value) : String(value);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-semibold text-gray-800">{label}</span>
          {helpText && (
            <div className="relative">
              <button
                type="button"
                className="text-black hover:text-black transition-colors"
                onMouseEnter={() => setShowHelp(true)}
                onMouseLeave={() => setShowHelp(false)}
                onClick={() => setShowHelp(h => !h)}
                aria-label="Help"
              >
                <HelpCircle size={14} />
              </button>
              {showHelp && (
                <div className="absolute z-50 left-6 top-0 w-72 bg-gray-900 text-white text-xs rounded-lg p-3 shadow-xl leading-relaxed">
                  {helpText}
                </div>
              )}
            </div>
          )}
        </div>
        <span className={`text-sm font-bold ${valueColor}`}>{display}</span>
      </div>
      <input
        type="range"
        min={stepped ? stepped[0] : min}
        max={stepped ? stepped[stepped.length - 1] : max}
        step={stepped ? 'any' : step}
        value={value}
        disabled={disabled}
        data-testid={testId}
        onKeyDown={onKeyDown}
        onChange={e => { const v = parseFloat(e.target.value); onChange(stepped ? nearestStop(stepped, v) : v); }}
        className="w-full h-1.5 bg-gray-200 rounded-full appearance-none cursor-pointer accent-blue-600 disabled:opacity-50 disabled:cursor-not-allowed"
      />
      {(leftLabel || rightLabel) && (
        <div className="flex justify-between text-xs text-black">
          <span>{leftLabel}</span>
          <span>{rightLabel}</span>
        </div>
      )}
    </div>
  );
}