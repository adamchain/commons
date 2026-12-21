import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { connectMongo } from "./lib/db.js";
import { hydrateImagesFromMongo, hydrateSnapshotFromMongo, restoreHappenedOutcomes } from "./hydrate.js";
import { warmAdminDashboardLogs } from "./lib/adminDashboard.js";
import { warmCoverCatalog } from "./lib/coverCatalog.js";
import { adminAuthRouter } from "./routes/adminAuth.js";
import { adminRouter } from "./routes/admin.js";
import { authRouter } from "./routes/auth.js";
import { cardImagesRouter } from "./routes/cardImages.js";
import { chatRouter } from "./routes/chat.js";
import { communitiesRouter } from "./routes/communities.js";
import { devicesRouter } from "./routes/devices.js";
import { feedbackRouter } from "./routes/feedback.js";
import { imagesRouter } from "./routes/images.js";
import { primeImageCache, rememberImageOrigin } from "./lib/imageCache.js";
import { forumsRouter } from "./routes/forums.js";
import { neighborhoodsRouter } from "./routes/neighborhoods.js";
import { notificationsRouter } from "./routes/notifications.js";
import { plansRouter } from "./routes/plans.js";
import { profileRouter } from "./routes/profile.js";
import { placesRouter } from "./routes/places.js";
import { venuesRouter } from "./routes/venues.js";
import { linkPreviewRouter } from "./routes/linkPreview.js";
import { searchRouter } from "./routes/search.js";
import { usersRouter } from "./routes/users.js";
import { reportsRouter } from "./routes/reports.js";
import { shareRouter, injectPlanMeta, planIdFromDetailPath, injectCommunityMeta, communityIdFromDetailPath, } from "./routes/share.js";
import { helpchatRouter } from "./routes/helpchat.js";
import { store } from "./store.js";
import { readFileSync } from "node:fs";
import { startNudgeSchedulers } from "./lib/nudges.js";
import { publicWebOrigin } from "./lib/publicOrigin.js";
import { seedIfEmpty } from "./seed.js";
import { ensureLaunchAccessCodes } from "./lib/accessCodes.js";
import { findLiveCommunityBySlug, linkGatherCommunity } from "./lib/communityPublic.js";
const app = express();
app.disable("x-powered-by");
// Railway (and most hosts) terminate TLS and set X-Forwarded-For. One hop
// so login rate limits see the client, not the proxy.
app.set("trust proxy", 1);
const port = Number(process.env.PORT ?? 4000);
const clientUrl = process.env.APP_URL ?? "http://localhost:5173";
const isProduction = process.env.NODE_ENV === "production";
// Web build uses cookie auth with credentials; Capacitor builds use Bearer
// tokens from capacitor://localhost (iOS) or http://localhost (Android).
const NATIVE_ORIGINS = new Set([
    "capacitor://localhost",
    "ionic://localhost",
    "http://localhost",
]);
function isLocalDevOrigin(origin) {
    if (isProduction)
        return false;
    try {
        const u = new URL(origin);
        return ((u.protocol === "http:" || u.protocol === "https:") &&
            (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
    }
    catch {
        return false;
    }
}
app.use(cors({
    origin: (origin, cb) => {
        if (!origin ||
            origin === clientUrl ||
            NATIVE_ORIGINS.has(origin) ||
            isLocalDevOrigin(origin)) {
            cb(null, true);
            return;
        }
        cb(null, false);
    },
    credentials: true,
    exposedHeaders: ["X-Session-Token"],
}));
// Lift the default 100KB cap so resized avatar data URLs and richer plan
// payloads fit; resized 512px JPEGs are usually < 100KB but headroom matters.
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());
// Capture the host clients actually reach us on, so content-addressed image
// URLs (/api/img/<hash>) are absolute and work from native WKWebView too.
app.use((req, _res, next) => {
    const proto = req.headers["x-forwarded-proto"]?.split(",")[0]?.trim() || req.protocol;
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0]?.trim();
    if (host)
        rememberImageOrigin(`${proto}://${host}`);
    next();
});
let bootReady = false;
app.get("/api/health", (_req, res) => {
    res.json({ ok: true, ready: bootReady });
});
// Keep health and image bytes reachable while the snapshot loads. Every other
// API waits so clients do not read an empty in-memory store, and so forum
// routes cannot insert duplicate Mongo rows before hydrate finishes.
app.use((req, res, next) => {
    if (bootReady)
        return next();
    if (req.path === "/api/health" || req.path.startsWith("/api/img"))
        return next();
    if (req.path.startsWith("/api/")) {
        res.status(503).json({ error: "Commons is starting", ready: false });
        return;
    }
    next();
});
app.use("/api/img", imagesRouter);
app.use("/api/admin/auth", adminAuthRouter);
app.use("/api/admin", adminRouter);
app.use("/api/auth", authRouter);
app.use("/api/card-images", cardImagesRouter);
app.use("/api/communities", communitiesRouter);
app.use("/api/devices", devicesRouter);
app.use("/api/plans", plansRouter);
app.use("/api/places", placesRouter);
app.use("/api/venues", venuesRouter);
app.use("/api/neighborhoods", neighborhoodsRouter);
app.use("/api/feedback", feedbackRouter);
app.use("/api/forums", forumsRouter);
app.use("/api/profile", profileRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/link-preview", linkPreviewRouter);
app.use("/api/search", searchRouter);
app.use("/api/users", usersRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/helpchat", helpchatRouter);
app.use("/api", chatRouter); // chat router defines its own paths under /plans/.../conversation and /conversations/...
function pixelId(name, pattern) {
    const value = process.env[name]?.trim() ?? "";
    return pattern.test(value) ? value : null;
}
// Public. The marketing site loads these when the IDs are set. The iOS app
// does not. META_PIXEL_ID, GA_MEASUREMENT_ID, TIKTOK_PIXEL_ID.
app.get("/api/app/pixels", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json({
        metaPixelId: pixelId("META_PIXEL_ID", /^[0-9]{5,20}$/) ?? "1549893153826243",
        gaMeasurementId: pixelId("GA_MEASUREMENT_ID", /^G-[A-Z0-9]+$/i),
        tiktokPixelId: pixelId("TIKTOK_PIXEL_ID", /^[A-Za-z0-9]{10,40}$/),
    });
});
// Universal links. A shared Commons URL opens the installed app instead of
// Safari. Must be application/json and must not redirect. Apple's CDN fetches
// this file; a 301 on the apex host is why a bare oncommons.co link can miss.
const APPLE_APP_SITE_ASSOCIATION = {
    applinks: {
        apps: [],
        details: [
            {
                appID: "WU33P9WH4C.com.oncommons.mvp",
                appIDs: ["WU33P9WH4C.com.oncommons.mvp"],
                paths: [
                    "NOT /plans/*/og-image.png",
                    "NOT /plans/*/calendar.ics",
                    "NOT /communities/*/og-image.png",
                    "NOT /og-image.png",
                    "NOT /api/*",
                    "NOT /admin",
                    "NOT /admin/*",
                    "NOT /assets/*",
                    "NOT /.well-known/*",
                    "*",
                ],
                components: [
                    { "/": "/plans/*/og-image.png", exclude: true },
                    { "/": "/plans/*/calendar.ics", exclude: true },
                    { "/": "/communities/*/og-image.png", exclude: true },
                    { "/": "/og-image.png", exclude: true },
                    { "/": "/api/*", exclude: true },
                    { "/": "/admin", exclude: true },
                    { "/": "/admin/*", exclude: true },
                    { "/": "/assets/*", exclude: true },
                    { "/": "/.well-known/*", exclude: true },
                    { "/": "/*" },
                    { "/": "/" },
                ],
            },
        ],
    },
};
function sendAppleAppSiteAssociation(_req, res) {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(JSON.stringify(APPLE_APP_SITE_ASSOCIATION));
}
app.get("/.well-known/apple-app-site-association", sendAppleAppSiteAssociation);
app.get("/apple-app-site-association", sendAppleAppSiteAssociation);
// Android App Links. Fingerprints come from Play App Signing
// (ANDROID_SHA256_CERT_FINGERPRINTS, comma-separated). Without them the file
// still answers, and the app can be chosen by hand.
app.get("/.well-known/assetlinks.json", (_req, res) => {
    const fingerprints = (process.env.ANDROID_SHA256_CERT_FINGERPRINTS ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => /^[0-9A-F:]+$/i.test(item));
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json([
        {
            relation: ["delegate_permission/common.handle_all_urls"],
            target: {
                namespace: "android_app",
                package_name: "com.oncommons.mvp",
                sha256_cert_fingerprints: fingerprints,
            },
        },
    ]);
});
// Public. The installed app compares this to its own version on launch.
app.get("/api/app/release", (_req, res) => {
    const version = process.env.APP_LATEST_VERSION?.trim() || "3.9";
    const minVersion = process.env.APP_MIN_VERSION?.trim() || "";
    const storeUrl = process.env.APP_STORE_URL?.trim() || null;
    res.json({
        version,
        minVersion: minVersion && /^\d+(\.\d+){0,3}$/.test(minVersion) ? minVersion : null,
        storeUrl: storeUrl && /^https?:\/\//.test(storeUrl) ? storeUrl : null,
    });
});
// Public share-card image endpoint (no auth — crawlers fetch it). Reachable in
// dev (localhost:4000) and prod alike, before the SPA catch-all.
app.use(shareRouter);
// Absolute public base for og:* URLs: prefer the configured origin, else derive
// from the request so previews work on any deploy/preview host.
function publicOrigin(req) {
    if (isProduction)
        return publicWebOrigin();
    const proto = req.headers["x-forwarded-proto"]?.split(",")[0] || req.protocol;
    return `${proto}://${req.get("host")}`;
}
if (isProduction) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const clientDist = path.resolve(here, "../../client/dist");
    const indexHtml = readFileSync(path.join(clientDist, "index.html"), "utf8");
    app.use(express.static(clientDist));
    app.use((req, res, next) => {
        if (req.path.startsWith("/api"))
            return next();
        // Give plan-detail links (/plans/:id) their own social preview by injecting
        // plan-specific OG/Twitter tags; the SPA still boots on top for real users.
        const planId = planIdFromDetailPath(req.path);
        if (planId) {
            const plan = store.findPlanById(planId);
            if (plan) {
                res.setHeader("Cache-Control", "public, max-age=120");
                res.type("html").send(injectPlanMeta(indexHtml, plan, publicOrigin(req)));
                return;
            }
        }
        const shortSlug = /^\/c\/([^/]+)\/?$/.exec(req.path);
        if (shortSlug) {
            const community = findLiveCommunityBySlug(decodeURIComponent(shortSlug[1] ?? ""));
            if (community) {
                res.setHeader("Cache-Control", "public, max-age=120");
                res.type("html").send(injectCommunityMeta(indexHtml, community, publicOrigin(req)));
                return;
            }
        }
        const communityId = communityIdFromDetailPath(req.path);
        if (communityId) {
            const community = store.findCommunityById(communityId);
            if (community) {
                res.setHeader("Cache-Control", "public, max-age=120");
                res.type("html").send(injectCommunityMeta(indexHtml, community, publicOrigin(req)));
                return;
            }
        }
        res.sendFile(path.join(clientDist, "index.html"));
    });
}
/** Drop leftover community personas. They have no login of their own. */
function removeCommunitySubAccounts() {
    const leftovers = store.listUsers().filter((user) => {
        const source = user.accountSource;
        return source === "sub" || user.phoneNumber.startsWith("sub:");
    });
    for (const user of leftovers)
        store.deleteUserCascade(user.id);
    if (leftovers.length > 0) {
        console.log(`[boot] removed ${leftovers.length} community sub account(s)`);
    }
}
/** Hash every stored image data URL so /api/img/<hash> resolves after a cold start. */
function primeImages() {
    primeImageCache((function* () {
        for (const u of store.listUsers()) {
            yield u.avatarPhotoDataUrl;
            if (u.profilePhotos)
                yield* u.profilePhotos;
        }
        for (const p of store.listPlans())
            yield p.flyerDataUrl;
    })());
}
async function finishBoot() {
    const started = Date.now();
    console.log("[boot] hydrating snapshot from Mongo…");
    // Mongo is the source of truth. After connecting, pull everything into the
    // in-memory snapshot so sync reads in `store` see prod data on a cold
    // container start. If Mongo isn't connected (no MONGODB_URI), the snapshot
    // keeps whatever it loaded from data.json (local dev).
    let hydrated = await hydrateSnapshotFromMongo();
    for (let attempt = 2; !hydrated && attempt <= 3; attempt += 1) {
        console.log(`[boot] hydrate retry ${attempt}/3…`);
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        hydrated = await hydrateSnapshotFromMongo();
    }
    if (!hydrated) {
        console.error("[boot] hydrate failed — retrying in the background; API stays in starting mode");
        setTimeout(() => {
            void finishBoot().catch((err) => {
                console.error("[boot] post-listen setup failed", err);
            });
        }, 15_000).unref?.();
        return;
    }
    console.log("[boot] warming admin dashboard logs");
    warmAdminDashboardLogs();
    removeCommunitySubAccounts();
    // Idempotent — fills any missing InterestTag forum rows after hydrate (or
    // when Mongo is offline and the snapshot came from data.json).
    store.ensureForumsForInterests();
    console.log("[boot] ensuring launch access codes");
    try {
        await Promise.race([
            ensureLaunchAccessCodes(),
            new Promise((_, reject) => {
                setTimeout(() => reject(new Error("access codes timed out after 20000ms")), 20_000);
            }),
        ]);
    }
    catch (err) {
        console.error("[boot] access codes skipped", err);
    }
    linkGatherCommunity();
    console.log("[boot] seeding if empty");
    await seedIfEmpty();
    startNudgeSchedulers({ deferMs: isProduction ? 60_000 : 0 });
    warmCoverCatalog();
    bootReady = true;
    console.log(`[boot] ready in ${Date.now() - started}ms`);
    // Images load after the gate opens. The base64 payloads are large enough
    // that waiting would add 60+ seconds to boot. Users see placeholder avatars
    // for a few seconds until primeImages() runs.
    void (async () => {
        try {
            await hydrateImagesFromMongo();
            primeImages();
            console.log("[boot] images primed");
        }
        catch (err) {
            console.error("[boot] image hydrate failed", err);
        }
    })();
    // Category cleanup and happened-outcome restore write to Mongo. Run them
    // after the API is serving so a slow scan cannot keep boot from finishing.
    try {
        const categoryMigrated = store.migrateCommunityCategories();
        if (categoryMigrated)
            console.log(`[boot] migrated ${categoryMigrated} community categories`);
        const happenedRestored = await restoreHappenedOutcomes();
        if (happenedRestored)
            console.log(`[boot] restored ${happenedRestored} plan outcomes`);
    }
    catch (err) {
        console.error("[boot] post-ready maintenance failed", err);
    }
}
async function bootstrap() {
    await connectMongo();
    await new Promise((resolve) => {
        app.listen(port, () => {
            console.log(`Commons API listening on http://localhost:${port}`);
            resolve();
        });
    });
    void finishBoot().catch((err) => {
        console.error("[boot] post-listen setup failed", err);
    });
}
bootstrap().catch((err) => {
    console.error("[boot]", err);
    process.exit(1);
});
