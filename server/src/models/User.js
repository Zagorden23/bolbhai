import mongoose from 'mongoose';
import { EFFORTS, SPEEDS, cleanEffort } from '../services/effort.js';

const otpSchema = new mongoose.Schema(
  {
    digest: { type: String, default: '' },
    expiresAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    lastSentAt: { type: Date, default: null },
  },
  { _id: false },
);

const locationSchema = new mongoose.Schema(
  {
    lat: { type: Number },
    lon: { type: Number },
    accuracy: { type: Number, default: null },
    label: { type: String, default: '', maxlength: 120 },
    timezone: { type: String, default: '', maxlength: 80 },
    source: { type: String, enum: ['gps', 'device', 'manual'], default: 'gps' },
    updatedAt: { type: String, default: '' },
  },
  { _id: false },
);

const prefsSchema = new mongoose.Schema(
  {
    defaultMode: { type: String, enum: ['chat', 'agent', 'research', 'create', 'guide', 'act'], default: 'agent' },
    defaultModel: { type: String, default: '' },
    effort: { type: String, enum: EFFORTS, default: 'auto' },
    voiceOutput: { type: Boolean, default: false },
    voice: { type: String, enum: ['female', 'male'], default: 'female' },
    memoryEnabled: { type: Boolean, default: true },
    autoScreenContext: { type: Boolean, default: false },
    locationAccess: { type: Boolean, default: true },
    location: { type: locationSchema, default: null },
    guardMode: { type: Boolean, default: true },
    actionSpeed: { type: String, enum: SPEEDS, default: 'balanced' },
    instructions: { type: String, default: '', maxlength: 1500 }, // the user's own wishes for how BolBhai works
    // Which computer the AI may use (services/computers.js). '' = not chosen yet.
    computerMode: { type: String, enum: ['', 'cloud', 'physical'], default: '' },
    deviceId: { type: String, default: '' },
  },
  { _id: false },
);

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    passwordHash: { type: String, required: true },
    // Goes up when the password changes, which ends every session signed with an older number.
    sessionVersion: { type: Number, default: 0 },
    emailVerified: { type: Boolean, default: false },
    avatarColor: { type: String, default: '#ff9b52' },
    prefs: { type: prefsSchema, default: () => ({}) },
    // Two codes by email, kept apart: one for a new password, one for signing in.
    otp: { type: otpSchema, default: () => ({}) },
    signinOtp: { type: otpSchema, default: () => ({}) },
    // Pairing from before an account could have several computers; moved to a Device on its next poll.
    bridgeTokenHash: { type: String, select: false, index: true, sparse: true },
    lastActiveAt: { type: Date },
    // The key of the user's own OpenRouter account, encrypted (services/openRouter.js). Never send it anywhere else.
    openRouterKey: { type: String },
    // Suggested automations the user said no to, as their key words (see services/habits.js).
    dismissedHabits: { type: [String], default: [] },
  },
  { timestamps: true },
);

userSchema.methods.toPublic = function toPublic() {
  return {
    id: String(this._id),
    name: this.name,
    email: this.email,
    avatarColor: this.avatarColor,
    prefs: {
      defaultMode: this.prefs?.defaultMode || 'agent',
      defaultModel: this.prefs?.defaultModel || '',
      effort: cleanEffort(this.prefs?.effort),
      voiceOutput: Boolean(this.prefs?.voiceOutput),
      voice: this.prefs?.voice || 'female',
      memoryEnabled: this.prefs?.memoryEnabled !== false,
      autoScreenContext: Boolean(this.prefs?.autoScreenContext),
      locationAccess: this.prefs?.locationAccess !== false,
      location: this.prefs?.locationAccess === false ? null : this.prefs?.location || null,
      guardMode: this.prefs?.guardMode !== false,
      actionSpeed: this.prefs?.actionSpeed || 'balanced',
      instructions: this.prefs?.instructions || '',
    },
    openRouter: Boolean(this.openRouterKey),
    createdAt: this.createdAt,
  };
};

export const User = mongoose.model('User', userSchema);
