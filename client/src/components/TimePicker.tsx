import { useState } from "react";
import { BottomSheet } from "./ui/BottomSheet";
import { formatPlanTime } from "../lib/format";

/**
 * Plan time picker. Replaces <input type="time">, which on Android opens the
 * system clock. That clock is an hour face first, and minute changes (6:30 →
 * 6:45) often never stick — especially on a field that's visually hidden.
 * Hours, five-minute marks, and AM/PM are the same on every phone.
 */

const MINUTE_STEP = 5;

type Draft = { hour12: number; minute: number; pm: boolean };

function parseTime(value: string): Draft {
  const [hStr, mStr = "00"] = value.split(":");
  let h = Number(hStr);
  let minute = Number(mStr);
  if (!Number.isFinite(h) || h < 0 || h > 23) h = 19;
  if (!Number.isFinite(minute) || minute < 0 || minute > 59) minute = 0;
  return { hour12: h % 12 === 0 ? 12 : h % 12, minute, pm: h >= 12 };
}

function toHHMM(draft: Draft): string {
  let h = draft.hour12 % 12;
  if (draft.pm) h += 12;
  return `${String(h).padStart(2, "0")}:${String(draft.minute).padStart(2, "0")}`;
}

function minuteChoices(current: number): number[] {
  const marks = Array.from({ length: 60 / MINUTE_STEP }, (_, i) => i * MINUTE_STEP);
  if (!marks.includes(current)) marks.push(current);
  marks.sort((a, b) => a - b);
  return marks;
}

export function TimePicker({
  id,
  value,
  onChange,
  invalid = false,
  variant = "meta",
  placeholder = "Pick a time",
}: {
  id?: string;
  value: string;
  onChange: (time: string) => void;
  invalid?: boolean;
  /** "meta" matches the plan row. "inline" matches the right-aligned edit field. */
  variant?: "meta" | "inline";
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => parseTime(value || "19:00"));

  function openPicker() {
    setDraft(parseTime(value || "19:00"));
    setOpen(true);
  }

  function commit() {
    onChange(toHHMM(draft));
    setOpen(false);
  }

  const label = value ? formatPlanTime(value, false) : placeholder;
  const preview = formatPlanTime(toHHMM(draft), false);
  const minutes = minuteChoices(draft.minute);

  return (
    <>
      <button
        type="button"
        id={id}
        className={`time-picker-trigger${variant === "inline" ? " time-picker-trigger--inline" : ""}`}
        aria-haspopup="dialog"
        aria-invalid={invalid || undefined}
        onClick={openPicker}
      >
        <span className={`plan-meta-value${value ? "" : " is-placeholder"}`}>{label}</span>
      </button>
      {open && (
        <BottomSheet onClose={() => setOpen(false)} labelledBy="time-picker-title">
          <div id="time-picker-title" className="sheet-title">Time</div>
          <p className="time-picker-preview">{preview}</p>
          <div className="time-picker-ampm" role="group" aria-label="AM or PM">
            <button
              type="button"
              className={`time-picker-chip ${!draft.pm ? "is-active" : ""}`}
              aria-pressed={!draft.pm}
              onClick={() => setDraft((d) => ({ ...d, pm: false }))}
            >
              AM
            </button>
            <button
              type="button"
              className={`time-picker-chip ${draft.pm ? "is-active" : ""}`}
              aria-pressed={draft.pm}
              onClick={() => setDraft((d) => ({ ...d, pm: true }))}
            >
              PM
            </button>
          </div>
          <div className="time-picker-label" id="time-picker-hours">Hour</div>
          <div className="time-picker-grid time-picker-grid--hours" role="group" aria-labelledby="time-picker-hours">
            {Array.from({ length: 12 }, (_, i) => i + 1).map((hour) => (
              <button
                key={hour}
                type="button"
                className={`time-picker-chip ${draft.hour12 === hour ? "is-active" : ""}`}
                aria-pressed={draft.hour12 === hour}
                onClick={() => setDraft((d) => ({ ...d, hour12: hour }))}
              >
                {hour}
              </button>
            ))}
          </div>
          <div className="time-picker-label" id="time-picker-minutes">Minute</div>
          <div className="time-picker-grid time-picker-grid--minutes" role="group" aria-labelledby="time-picker-minutes">
            {minutes.map((minute) => (
              <button
                key={minute}
                type="button"
                className={`time-picker-chip ${draft.minute === minute ? "is-active" : ""}`}
                aria-pressed={draft.minute === minute}
                onClick={() => setDraft((d) => ({ ...d, minute }))}
              >
                {String(minute).padStart(2, "0")}
              </button>
            ))}
          </div>
          <button type="button" className="btn-primary btn-block time-picker-done" onClick={commit}>
            Done
          </button>
        </BottomSheet>
      )}
    </>
  );
}
