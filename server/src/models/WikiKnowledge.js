import mongoose from 'mongoose';

const wikiSynapseSchema = new mongoose.Schema(
  {
    targetId: { type: String, required: true },
    weight: { type: Number, default: 0.4, min: 0.05, max: 1.0 },
    kind: { type: String, enum: ['associative', 'callosal'], default: 'associative' },
  },
  { _id: false },
);

const wikiKnowledgeSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    slug: { type: String, required: true, trim: true, maxlength: 120 },
    pageId: { type: Number, default: 0 },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    domain: { type: String, default: 'general', trim: true, maxlength: 60 },
    description: { type: String, default: '', trim: true, maxlength: 200 },
    summary: { type: String, required: true, trim: true, maxlength: 900 },
    aliases: { type: [String], default: [] },
    url: { type: String, required: true, trim: true, maxlength: 400 },
    lang: { type: String, default: 'en', maxlength: 8 },
    revisionAt: { type: String, default: '', maxlength: 20 },
    hemisphere: { type: String, enum: ['left', 'right', 'bilateral'], default: 'left' },
    cortex: { type: String, enum: ['procedural', 'semantic', 'episodic', 'affective'], default: 'semantic' },
    stability: { type: Number, default: 365, min: 30, max: 730 },
    fires: { type: Number, default: 1 },
    lastRecalledAt: { type: Date, default: Date.now },
    embedding: { type: [Number], default: undefined },
    synapses: { type: [wikiSynapseSchema], default: [] },
  },
  { timestamps: true, autoCreate: false, autoIndex: false },
);

wikiKnowledgeSchema.index({ userId: 1, slug: 1 }, { unique: true });
wikiKnowledgeSchema.index({ userId: 1, updatedAt: -1 });

wikiKnowledgeSchema.methods.toPublic = function toPublic() {
  return {
    id: `user_wiki_${this.slug}`,
    title: this.title,
    domain: this.domain,
    description: this.description,
    summary: this.summary,
    aliases: this.aliases || [],
    url: this.url,
    lang: this.lang || 'en',
    revisionAt: this.revisionAt || '',
    hemisphere: this.hemisphere || 'left',
    stability: Number(this.stability) || 365,
    fires: Number(this.fires) || 1,
    synapseCount: Array.isArray(this.synapses) ? this.synapses.length : 0,
    updatedAt: this.updatedAt,
  };
};

export const WikiKnowledge = mongoose.model('WikiKnowledge', wikiKnowledgeSchema);
