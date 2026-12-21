import { Router } from "express";
import { requireAuth } from "../middleware/requireAuth.js";
import { emit } from "../lib/notify.js";
import { store } from "../store.js";
import { demoPlanHiddenFrom, isDemoAccount } from "../lib/feedScope.js";
import { datedPlanIsPast } from "../lib/planTime.js";
import { findUserById, findUsersByIds } from "../userRepo.js";
export const notificationsRouter = Router();
function resolutionFor(n, viewer) {
    if (n.kind === "networkRequest" && n.profileUserId && viewer) {
        if ((viewer.networkIds ?? []).includes(n.profileUserId))
            return "accepted";
        if (!(viewer.incomingNetworkRequests ?? []).includes(n.profileUserId))
            return "closed";
    }
    if (n.kind === "communityJoinRequest" && n.communityId && n.profileUserId) {
        const membership = store.findCommunityMembership(n.communityId, n.profileUserId);
        if (membership?.status === "active")
            return "accepted";
        if (!membership || membership.status !== "pending")
            return "closed";
    }
    return undefined;
}
notificationsRouter.get("/", requireAuth, async (req, res) => {
    const userId = String(req.userId);
    const viewer = await findUserById(userId);
    const rows = store
        .listNotificationsForUser(userId, 50)
        .filter((n) => n.kind !== "communityReview")
        .filter((n) => {
        if (!viewer || isDemoAccount(viewer))
            return true;
        const ids = [n.planId, ...(n.planIds ?? [])].filter((id) => Boolean(id));
        if (ids.length === 0)
            return true;
        return ids.some((id) => {
            const plan = store.findPlanById(id);
            return !plan || !demoPlanHiddenFrom(plan, viewer);
        });
    })
        .filter((n) => {
        // A past plan only asks "Did it happen?". Drop a "Still on?" that
        // already went out for one.
        if (n.kind !== "planStillOn" || !n.planId)
            return true;
        const plan = store.findPlanById(n.planId);
        return !plan || !datedPlanIsPast(plan);
    });
    const users = await findUsersByIds(rows.map((n) => n.profileUserId).filter((id) => Boolean(id)));
    const dtos = rows.map((n) => {
        const actor = n.profileUserId ? users.get(n.profileUserId) : undefined;
        const resolution = resolutionFor(n, viewer ?? undefined);
        return {
            id: n.id,
            kind: n.kind,
            body: n.body,
            planId: n.planId,
            ...(n.planIds?.length ? { planIds: n.planIds } : {}),
            conversationId: n.conversationId,
            profileUserId: n.profileUserId,
            communityId: n.communityId,
            ...(actor
                ? {
                    actor: {
                        id: actor.id,
                        firstName: actor.firstName || "Someone",
                        avatarSeed: actor.avatarSeed,
                        avatarStyle: actor.avatarStyle,
                        ...(actor.avatarParams ? { avatarParams: actor.avatarParams } : {}),
                        ...(actor.avatarPhotoDataUrl ? { avatarPhotoDataUrl: actor.avatarPhotoDataUrl } : {}),
                    },
                }
                : {}),
            createdAt: n.createdAt,
            readAt: n.readAt,
            ...(n.openedAt ? { openedAt: n.openedAt } : {}),
            ...(resolution ? { resolution } : {}),
        };
    });
    res.json({ notifications: dtos });
});
function compareVersions(installed, latest) {
    const a = installed.split(".").map((n) => parseInt(n, 10) || 0);
    const b = latest.split(".").map((n) => parseInt(n, 10) || 0);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const d = (a[i] ?? 0) - (b[i] ?? 0);
        if (d !== 0)
            return d;
    }
    return 0;
}
/** Drop an "update the app" row into Activity when this install is behind. */
notificationsRouter.post("/app-update", requireAuth, async (req, res) => {
    const installed = typeof req.body?.installed === "string" ? req.body.installed.trim().slice(0, 20) : "";
    if (!/^\d+(\.\d+){0,3}$/.test(installed)) {
        res.status(400).json({ error: "installed version required" });
        return;
    }
    const latest = (process.env.APP_LATEST_VERSION?.trim() || "3.9").slice(0, 20);
    const userId = String(req.userId);
    if (!/^\d+(\.\d+){0,3}$/.test(latest) || compareVersions(installed, latest) >= 0) {
        store.deleteNotificationsByKind(userId, "appUpdate");
        res.json({ ok: true, needed: false });
        return;
    }
    await emit({
        userId,
        kind: "appUpdate",
        body: "A newer version of Commons is ready. Update to keep chatting and posting.",
        dedupKey: `appUpdate:${userId}:${latest}`,
    });
    res.json({ ok: true, needed: true });
});
notificationsRouter.post("/read", requireAuth, (req, res) => {
    const userId = String(req.userId);
    const count = store.markAllNotificationsRead(userId);
    res.json({ ok: true, count });
});
notificationsRouter.post("/clear", requireAuth, (req, res) => {
    const userId = String(req.userId);
    const count = store.clearAllNotificationsForUser(userId);
    res.json({ ok: true, count });
});
notificationsRouter.post("/:id/open", requireAuth, (req, res) => {
    const userId = String(req.userId);
    const row = store.markNotificationOpened(userId, String(req.params.id));
    if (!row) {
        res.status(404).json({ error: "Notification not found" });
        return;
    }
    res.json({ ok: true, openedAt: row.openedAt ?? null });
});
notificationsRouter.delete("/:id", requireAuth, (req, res) => {
    const userId = String(req.userId);
    const ok = store.deleteNotification(userId, String(req.params.id));
    res.json({ ok });
});
