import mongoose from "mongoose";
export async function connectMongo() {
    const uri = process.env.MONGODB_URI?.trim();
    if (!uri) {
        console.warn("[db] MONGODB_URI not set — users live in data.json only");
        return;
    }
    try {
        await mongoose.connect(uri, {
            maxPoolSize: 20,
            serverSelectionTimeoutMS: 15_000,
            // Large base64 image payloads (user avatars, plan flyers, community covers)
            // can take 2–3 minutes to stream from MongoDB. 0 = no socket-level timeout;
            // our application-layer timeouts in hydrate.ts govern critical queries.
            socketTimeoutMS: 0,
            // Production already has its indexes. Building them again on every boot
            // stalls deploys and can lock collections while the API is trying to start.
            autoIndex: false,
            autoCreate: false,
        });
        console.log("[db] MongoDB connected");
    }
    catch (err) {
        const code = err && typeof err === "object" && "code" in err ? err.code : undefined;
        const isAuth = code === 8000 || (err instanceof Error && /authentication failed/i.test(err.message));
        if (isAuth) {
            console.error("[db] MongoDB authentication failed (Atlas code 8000).\n" +
                "  • In Atlas: Database Access → confirm user/password; Network Access → allow your IP.\n" +
                "  • In server/.env: URL-encode special characters in the password (@ → %40, etc.).\n" +
                "  • Local dev without Atlas: remove or comment out MONGODB_URI (uses server/data.json).");
        }
        throw err;
    }
}
export function isMongoConnected() {
    return mongoose.connection.readyState === 1;
}
