import { useEffect, useRef, type ChangeEvent } from "react";
import { CalendarClock, ChevronDown } from "lucide-react";
import { formatDateTimeLocal, parseRangeToMs } from "../lib/time";
import type { TimeRangeOption } from "../types";

export type TimePickerProps = {
  timeRanges: TimeRangeOption[];
  timeRange: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onTimeRangeChange: (value: string) => void;
  onApply: (nextStart?: string, nextEnd?: string, nextRange?: string) => void;
  startTime: string;
  endTime: string;
  onStartTimeChange: (value: string) => void;
  onEndTimeChange: (value: string) => void;
};

function TimePicker({
  timeRanges,
  timeRange,
  open,
  onToggle,
  onClose,
  onTimeRangeChange,
  onApply,
  startTime,
  endTime,
  onStartTimeChange,
  onEndTimeChange
}: TimePickerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  const currentLabel =
    timeRanges.find((range) => range.value === timeRange)?.label || "";
  const formatCustomLabel = (value: string) => value.replace("T", " ");
  const customLabel =
    startTime && endTime
      ? `${formatCustomLabel(startTime)} – ${formatCustomLabel(endTime)}`
      : "Custom range";
  const buttonLabel =
    timeRange === "custom" || !currentLabel
      ? customLabel
      : `Last ${currentLabel}`;

  const isInvalidCustom =
    Boolean(startTime && endTime) &&
    new Date(startTime).getTime() >= new Date(endTime).getTime();

  return (
    <div className="time-picker" ref={rootRef}>
      <button
        type="button"
        className="time-picker-button"
        onClick={onToggle}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <CalendarClock size={15} aria-hidden="true" />
        <span>{buttonLabel}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div
          className="time-picker-panel"
          role="dialog"
          aria-label="Select time range"
          style={{
            position: "absolute",
            top: "calc(100% + 8px)",
            right: 0,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-strong)",
            borderRadius: 12,
            boxShadow: "var(--shadow-md)",
            padding: 12,
            zIndex: 40
          }}
        >
          <div className="time-picker-header">
            <span>Relative time</span>
            <button
              className="time-picker-close"
              type="button"
              onClick={onClose}
              aria-label="Close time picker"
            >
              ×
            </button>
          </div>
          <div className="time-picker-grid">
            {timeRanges.map((range) => (
              <button
                key={range.value}
                type="button"
                className={`time-pill ${timeRange === range.value ? "active" : ""}`}
                onClick={() => {
                  onTimeRangeChange(range.value);
                  const now = new Date();
                  const rangeMs = parseRangeToMs(range.value);
                  const startValue = formatDateTimeLocal(
                    new Date(now.getTime() - rangeMs)
                  );
                  const endValue = formatDateTimeLocal(now);
                  onApply(startValue, endValue, range.value);
                  onClose();
                }}
              >
                {range.label}
              </button>
            ))}
          </div>
          <div className="time-picker-divider"></div>
          <div className="time-picker-header">
            <span>Custom range</span>
          </div>
          <div className="time-picker-fields">
            <label className="time-field">
              <span>From</span>
              <input
                type="datetime-local"
                value={startTime}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  onStartTimeChange(event.target.value)
                }
              />
            </label>
            <label className="time-field">
              <span>To</span>
              <input
                type="datetime-local"
                value={endTime}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  onEndTimeChange(event.target.value)
                }
              />
            </label>
          </div>
          {isInvalidCustom ? (
            <div className="time-picker-error">
              Start time must be earlier than end time.
            </div>
          ) : null}
          <div className="time-picker-actions">
            <button
              type="button"
              className="time-apply-button"
              disabled={isInvalidCustom}
              onClick={() => {
                onApply();
                onClose();
              }}
            >
              Apply
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default TimePicker;
