import mongoose from 'mongoose';

const assetSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, default: 'file', maxlength: 160 },
    mime: { type: String, default: 'application/octet-stream' },
    size: { type: Number, default: 0 },
    kind: { type: String, enum: ['image', 'text', 'file'], default: 'file' },
    data: { type: Buffer, required: true, select: false },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    source: { type: String, enum: ['upload', 'screen', 'generated'], default: 'upload' },
  },
  { timestamps: true },
);

assetSchema.methods.toPublic = function toPublic() {
  return {
    id: String(this._id),
    name: this.name,
    mime: this.mime,
    size: this.size,
    kind: this.kind,
    width: this.width,
    height: this.height,
    source: this.source,
    url: `/api/assets/${this._id}`,
    createdAt: this.createdAt,
  };
};

export const Asset = mongoose.model('Asset', assetSchema);
