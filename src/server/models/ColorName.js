import mongoose from "mongoose";

// Names the admin gave to custom (non-palette) colours. Products keep storing
// the hex code; every screen, mail and document shows this name instead.
const ColorNameSchema = new mongoose.Schema(
  {
    // Upper-case "#RRGGBB".
    value: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      match: /^#[0-9A-F]{6}$/,
    },
    labels: {
      tr: { type: String, trim: true, default: "" },
      en: { type: String, trim: true, default: "" },
    },
  },
  { timestamps: true }
);

export default mongoose.models["ColorName"] ||
  mongoose.model("ColorName", ColorNameSchema);
