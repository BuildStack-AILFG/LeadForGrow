import mongoose from 'mongoose';

/**
 * One phone call made or received on a business's cloud number (Exotel).
 * Webhook retries upsert by (provider, providerCallSid), so a call is never logged twice.
 */
const CallLogSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead' },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // agent who placed / was meant to take the call
    provider: { type: String, enum: ['exotel'], default: 'exotel' },
    providerCallSid: { type: String },
    direction: { type: String, enum: ['outbound', 'inbound'], required: true },
    status: {
      type: String,
      enum: ['queued', 'ringing', 'in_progress', 'completed', 'busy', 'no_answer', 'failed', 'canceled', 'missed'],
      default: 'queued',
    },
    from: { type: String },
    to: { type: String },
    customerNumber: { type: String }, // the non-business side, whichever direction
    agentNumber: { type: String },
    businessNumber: { type: String },
    startedAt: { type: Date },
    endedAt: { type: Date },
    durationSec: { type: Number, default: 0 },
    recordingUrl: { type: String, select: false }, // provider URL — only the server streams it
    hasRecording: { type: Boolean, default: false },
    notes: { type: String, maxlength: 5000 },
    outcome: { type: String, enum: ['interested', 'not_interested', 'call_back', 'wrong_number', 'no_answer', 'other', null], default: null },
    followUpTaskId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task' },
    error: { type: String },
    lastEventAt: { type: Date },
  },
  { timestamps: true }
);

CallLogSchema.index({ businessId: 1, createdAt: -1 });
CallLogSchema.index({ businessId: 1, leadId: 1, createdAt: -1 });
CallLogSchema.index({ businessId: 1, status: 1, createdAt: -1 });
CallLogSchema.index({ businessId: 1, userId: 1, createdAt: -1 });
CallLogSchema.index(
  { provider: 1, providerCallSid: 1 },
  { unique: true, partialFilterExpression: { providerCallSid: { $type: 'string' } } }
);

export default mongoose.models.CallLog || mongoose.model('CallLog', CallLogSchema);
