import mongoose from 'mongoose';

/** What BolBhai has seen of one AI model, for all users together: numbers only, nothing that anybody wrote. _id is modelKey(id). */
const modelRecordSchema = new mongoose.Schema(
  {
    _id: String,
    counts: { type: mongoose.Schema.Types.Mixed, default: {} }, // month -> { asked, failed, runs, bad, calls, slips }
    byKind: { type: mongoose.Schema.Types.Mixed, default: {} }, // kind -> month -> { asked, failed, runs, bad, calls, slips }
    exam: { type: { right: Number, of: Number, at: Date }, _id: false }, // of a new model that nobody has rated (newModels.js)
    examAttempt: { type: { failures: Number, lastAt: Date, nextAt: Date, error: String }, _id: false }, // retry backoff after a failed exam (newModels.js)
    free: { type: { yes: Boolean, at: Date }, _id: false }, // whether Google gives this Gemini model for free
  },
  { versionKey: false },
);

export const ModelRecord = mongoose.model('ModelRecord', modelRecordSchema);
