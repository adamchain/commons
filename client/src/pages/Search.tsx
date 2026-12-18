import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Search } from "lucide-react";
import { api } from "../api/http";
import { PlanCoverThumb, planPhotoUrl } from "../components/CoverThumb";
import { withoutMarkedDemoPlans } from "../lib/demoPlans";
import { formatPlanDate } from "../lib/format";
import { isIdeaPlan } from "../lib/planTime";
import type { PlanDTO, SearchResultsDTO } from "../types/shared";

const DEBOUNCE_MS = 250;
const MIN_QUERY = 2;

/**
 * Event search. Names only, and results show once the query is 2 characters.
 */
export function SearchPage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [plans, setPlans] = useState<PlanDTO[] | null>(null);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = query.trim();
    if (q.length < MIN_QUERY) {
      setPlans(null);
      setLoading(false);
      return;
    }
    const ac = new AbortController();
    setLoading(true);
    debounceRef.current = setTimeout(() => {
      void api<SearchResultsDTO>(`/api/search?scope=events&q=${encodeURIComponent(q)}`, { signal: ac.signal })
        .then((r) => {
          if (!ac.signal.aborted) setPlans(withoutMarkedDemoPlans(r.plans));
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setPlans([]);
        })
        .finally(() => {
          if (!ac.signal.aborted) setLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      ac.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query]);

  const q = query.trim();
  const ready = q.length >= MIN_QUERY;
  const noResults = ready && !loading && plans !== null && plans.length === 0;

  return (
    <main className="app-shell app-shell--mid app-shell--with-nav notif-page">
      <div className="notif-masthead">
        <header className="app-header app-header--minimal notif-header">
          <button
            type="button"
            className="back-circle"
            aria-label="Back"
            onClick={() => {
              if (window.history.length > 1) navigate(-1);
              else navigate("/");
            }}
          >
            <ArrowLeft size={18} strokeWidth={2} aria-hidden="true" />
          </button>
        </header>
        <h1 className="notif-page-title">Search</h1>
      </div>

      <div className="network-search-wrap">
        <Search size={18} strokeWidth={1.8} aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          className="network-search-input"
          placeholder="Search events"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search events"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
        />
      </div>

      {loading && ready && <p className="form-help">Searching…</p>}

      {noResults && <p className="form-help">No events match that.</p>}

      {plans && plans.length > 0 && (
        <ul className="search-event-list">
          {plans.map((plan) => (
            <li key={plan.id}>
              <Link to={`/plans/${plan.id}`} state={{ from: "search" }} className="search-event-row">
                <PlanCoverThumb
                  planId={plan.id}
                  flyerDataUrl={planPhotoUrl(plan)}
                  isIdea={isIdeaPlan(plan)}
                />
                <span className="search-event-copy">
                  <span className="search-event-name">{plan.title}</span>
                  <span className="search-event-meta">
                    {formatPlanDate(plan.date, { isFlexibleDate: plan.isFlexibleDate, isThisWeek: plan.isThisWeek })}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
