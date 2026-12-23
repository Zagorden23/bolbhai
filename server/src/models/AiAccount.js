import mongoose from 'mongoose';

/** An AI account the user brought along, with their own key from the company (services/ownAi.js). */
const aiAccountSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    company: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    baseUrl: { type: String, required: true },
    key: { type: String, required: true }, // encrypted; never send it anywhere but to baseUrl
    models: { type: [{ _id: false, id: String, name: String, context: Number, vision: Boolean, tools: Boolean }], default: [] },
    modelsAt: { type: Date, default: Date.now },
    auto: { type: Boolean, default: false }, // Auto may use it, which can cost the user money
  },
  { timestamps: true },
);
aiAccountSchema.index({ userId: 1, baseUrl: 1 }, { unique: true });

aiAccountSchema.methods.toPublic = function toPublic() {
  return { id: String(this._id), company: this.company, name: this.name, modelCount: this.models.length, auto: this.auto, createdAt: this.createdAt };
};

export const AiAccount = mongoose.model('AiAccount', aiAccountSchema);
