import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    phone: { type: String, required: true, unique: true },
    sentAt: { type: Date, required: true },
  },
  { timestamps: false },
);

// Auto-delete after 10 minutes so the collection never accumulates stale rows.
schema.index({ sentAt: 1 }, { expireAfterSeconds: 600 });

export const PhoneVerificationModel =
  mongoose.models.PhoneVerification ??
  mongoose.model("PhoneVerification", schema);
