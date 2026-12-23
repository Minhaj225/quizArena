import { model, Schema } from 'mongoose';

const refreshTokenSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  /** Every token that descends from one login. */
  familyId: { type: Schema.Types.ObjectId, required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  /** MongoDB deletes the document once this has passed. */
  expiresAt: { type: Date, required: true, expires: 0 },
  revokedAt: { type: Date, default: null },
  /** Set by rotation only, so it tells a rotated token from a logged-out one. */
  replacedBy: { type: Schema.Types.ObjectId, default: null },
});

export const RefreshTokenModel = model('RefreshToken', refreshTokenSchema);
