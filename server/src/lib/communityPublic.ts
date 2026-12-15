import { store, type CommunityRecord } from "../store.js";

/** URL slug for /c/<slug>. Lowercase, hyphenated, stable. */
export function slugifyName(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || "community";
}

export function communityPublicSlug(community: { slug?: string | null; name: string }): string {
  const stored = community.slug?.trim().toLowerCase();
  if (stored) return stored;
  return slugifyName(community.name);
}

/** Approved, visible community for a public /c/<slug> link. */
export function findLiveCommunityBySlug(raw: string): CommunityRecord | undefined {
  const want = slugifyName(raw);
  const rows = store
    .listCommunities()
    .filter(
      (c) =>
        c.creationStatus === "approved" &&
        !c.hiddenAt &&
        communityPublicSlug(c) === want,
    );
  return rows.find((c) => (c.slug ?? "").toLowerCase() === want) ?? rows[0];
}

/**
 * Point the GATHER signup code at the live Gather community when one exists.
 * The public page and onboarding still accept the code before that row is created.
 */
export function linkGatherCommunity(): void {
  const live = store
    .listCommunities()
    .filter((c) => c.creationStatus === "approved" && !c.hiddenAt);
  const already = live.find(
    (c) => (c.slug ?? "").toLowerCase() === "gather" || (c.accessCode ?? "").toUpperCase() === "GATHER",
  );
  const named = already ?? live.find((c) => /^gather\b/i.test(c.name.trim()));
  if (!named) {
    console.log("[communities] no Gather community yet — /c/gather still accepts the GATHER code");
    return;
  }
  const patch: Partial<CommunityRecord> = {};
  if (!named.slug) patch.slug = "gather";
  if (!named.accessCode) patch.accessCode = "GATHER";
  if (Object.keys(patch).length === 0) return;
  store.updateCommunity(named.id, patch);
  console.log(`[communities] Gather is /c/${patch.slug ?? named.slug ?? "gather"} code ${patch.accessCode ?? named.accessCode ?? "GATHER"}`);
}
