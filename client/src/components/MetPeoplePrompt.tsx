import { useEffect, useState } from "react";
import { api } from "../api/http";
import { Avatar } from "./Avatar";
import { useAuth } from "../context/AuthContext";
import type { PlanDTO, PublicUser } from "../types/shared";

/** After "Did it happen?" is yes: add the people who were there to your network. */
export function MetPeoplePrompt({
  planId,
  onDone,
  layout = "inline",
}: {
  planId: string;
  onDone?: () => void;
  layout?: "inline" | "card";
}) {
  const { user } = useAuth();
  const [people, setPeople] = useState<PublicUser[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api<PlanDTO>(`/api/plans/${planId}`)
      .then((plan) => {
        if (!active) return;
        const rows = [plan.creator, ...plan.participants.going];
        const seen = new Set<string>();
        const next: PublicUser[] = [];
        for (const person of rows) {
          if (!person?.id || person.id === user?.id || seen.has(person.id)) continue;
          seen.add(person.id);
          next.push(person);
        }
        setPeople(next);
        setPicked(next.map((person) => person.id));
      })
      .catch(() => active && setPeople([]));
    return () => {
      active = false;
    };
  }, [planId, user?.id]);

  async function save() {
    if (busy || picked.length === 0) {
      setDone(true);
      onDone?.();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/network-add", {
        method: "POST",
        body: JSON.stringify({ planId, userIds: picked }),
      });
      setDone(true);
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't add them");
      setBusy(false);
    }
  }

  if (done) return <span className="notif-row-cta notif-row-cta--done">Added to your network</span>;
  if (!people) return <span className="notif-row-sub">Finding who was there…</span>;
  if (people.length === 0) return <span className="notif-row-sub">No one else was marked going.</span>;

  if (layout === "card") {
    const shown = people.slice(0, 4);
    const extra = people.length - shown.length;
    return (
      <div className="wrap-met">
        <div className="wrap-met-head">
          <span>Add the people you met</span>
          <button type="button" className="wrap-met-all" disabled={busy || picked.length === 0} onClick={() => void save()}>
            {busy ? "Adding…" : "Add all"}
          </button>
        </div>
        <div className="wrap-met-faces">
          {shown.map((person) => {
            const on = picked.includes(person.id);
            return (
              <button
                key={person.id}
                type="button"
                className={`wrap-met-person ${on ? "is-on" : ""}`}
                aria-pressed={on}
                onClick={() =>
                  setPicked((current) =>
                    current.includes(person.id) ? current.filter((id) => id !== person.id) : [...current, person.id],
                  )
                }
              >
                <Avatar
                  seed={person.avatarSeed}
                  style={person.avatarStyle}
                  photoDataUrl={person.avatarPhotoDataUrl}
                  params={person.avatarParams}
                  name={person.firstName}
                  size="sm"
                />
                <span>{person.firstName}</span>
              </button>
            );
          })}
          {extra > 0 ? <span className="wrap-met-more">+{extra}</span> : null}
        </div>
        {error && <div className="onboarding-error">{error}</div>}
      </div>
    );
  }

  return (
    <div className="met-people" onClick={(e) => e.stopPropagation()}>
      <div className="notif-row-sub">Add the people you met</div>
      <div className="met-people-list">
        {people.map((person) => {
          const on = picked.includes(person.id);
          return (
            <button
              key={person.id}
              type="button"
              className={`hear-option ${on ? "is-selected" : ""}`}
              aria-pressed={on}
              onClick={() =>
                setPicked((current) =>
                  current.includes(person.id) ? current.filter((id) => id !== person.id) : [...current, person.id],
                )
              }
            >
              {person.firstName}
            </button>
          );
        })}
      </div>
      {error && <div className="onboarding-error">{error}</div>}
      <button type="button" className="notif-row-cta notif-row-accept" disabled={busy} onClick={() => void save()}>
        {busy ? "Adding…" : "Add them"}
      </button>
    </div>
  );
}
