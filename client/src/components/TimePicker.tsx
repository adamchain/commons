import { useState } from "react";
import { BottomSheet } from "./ui/BottomSheet";
import { formatPlanTime } from "../lib/format";
import { deviceOs } from "../lib/platform";

/**
 * Plan time. iPhone keeps the system wheel — that one works.
 * Android's clock is an hour face, and a minute change (6:30 → 6:45) often
 * never sticks, so Android gets hour / minute / AM-PM buttons instead.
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

type TimePickerProps = {
  id?: string;
  value: string;
  onChange: (time: string) => void;
  invalid?: boolean;
  /** "meta" matches the plan row. "inline" is a normal field. "overlay" covers an existing time label. */
  variant?: "meta" | "inline" | "overlay";
  placeholder?: string;
  /** Native picker only. Blocks times earlier than this "HH:MM" (today's plans). */
  min?: string;
};

export function TimePicker(props: TimePickerProps) {
  if (deviceOs() === "android") return <AndroidTimePicker {...props} />;
  return <NativeTimeInput {...props} />;
}

function NativeTimeInput({
  id,
  value,
  onChange,
  invalid = false,
  variant = "meta",
  placeholder = "Pick a time",
  min,
}: TimePickerProps) {
  if (variant === "overlay") {
    return (
      <input
        id={id}
        className="plan-meta-native-input"
        type="time"
        value={value}
        min={min}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  if (variant === "inline") {
    return (
      <input
        id={id}
        type="time"
        className="luma-input"
        value={value}
        min={min}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <span className="plan-meta-value-hit">
      <span className={`plan-meta-value ${value ? "" : "is-placeholder"}`}>
        {value ? formatPlanTime(value, false) : placeholder}
      </span>
      <input
        id={id}
        className="plan-meta-native-input"
        type="time"
        value={value}
        min={min}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  );
}

function AndroidTimePicker({
  id,
  value,
  onChange,
  invalid = false,
  variant = "meta",
  placeholder = "Pick a time",
}: TimePickerProps) {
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

  const sheet = open ? (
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
  ) : null;

  if (variant === "overlay") {
    return (
      <>
        <button
          type="button"
          id={id}
          className="plan-meta-native-input"
          aria-invalid={invalid || undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={label}
          onClick={openPicker}
        />
        {sheet}
      </>
    );
  }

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
      {sheet}
    </>
  );
}
