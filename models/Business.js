import mongoose from 'mongoose';
import crypto from 'crypto';
import { BUSINESS_PLAN_ENUM, applyPlanQuotas, isUnlimitedPlan } from '@/lib/plans';
import { withNewBusinessMessageDefaults } from '@/lib/crm/messageToggles';

// Revenue Intelligence Configuration Schema
const RevenueConfigSchema = new mongoose.Schema({
  // Average Deal Values
  avgDealValue: {
    min: { type: Number },
    typical: { type: Number, required: true },
    high: { type: Number },
    currency: { type: String, default: 'INR' }
  },

  // Service-wise Deal Values (Optional)
  serviceValues: [{
    name: { type: String, required: true },
    value: { type: Number, required: true },
    _id: false
  }],

  // SLA Settings
  sla: {
    firstResponseMinutes: { type: Number, default: 15 },
    followupMinutes: { type: Number, default: 60 }
  },

  // Working Hours
  workingHours: {
    days: { type: [Number], default: [1, 2, 3, 4, 5, 6] },
    startTime: { type: String, default: '09:00' },
    endTime: { type: String, default: '18:00' },
    timezone: { type: String, default: 'Asia/Kolkata' }
  },

  // Conversion Rates
  conversionRate: {
    low: { type: Number, default: 5 },
    avg: { type: Number, default: 10 },
    high: { type: Number, default: 20 }
  },

  // Lead Source Weighting
  sources: [{
    name: { type: String, required: true },
    weight: { type: Number, min: 0, max: 1, default: 0.5 },
    avgConversion: { type: Number, min: 0, max: 100, default: 0 },
    _id: false
  }],

  // Follow-up Strategy
  followup: {
    maxAttempts: { type: Number, default: 5 },
    gapMinutes: { type: Number, default: 1440 }
  },

  // Preferred Contact Channels
  preferredChannels: {
    type: [String],
    enum: ['call', 'whatsapp', 'email'],
    default: ['call', 'whatsapp']
  },

  // Team Roles (for future use)
  teamRoles: [{
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    role: { type: String },
    experienceLevel: { type: String },
    _id: false
  }],

  // Legal Acknowledgment
  estimationAcknowledged: { type: Boolean, default: false },

  // Timestamps
  configuredAt: { type: Date },
  lastUpdatedAt: { type: Date }
}, { _id: false });

const BusinessSettingsSchema = new mongoose.Schema({
  // Lead Assignment Strategy
  assignmentStrategy: {
    type: String,
    enum: ['solo', 'round-robin', 'least-busy'],
    default: 'solo'
  },

  // Notification Preferences
  notifications: {
    email: {
      enabled: { type: Boolean, default: true },
      recipients: [{ type: String }]
    },
    whatsapp: {
      enabled: { type: Boolean, default: false },
      recipients: [{ type: String }]
    },
    slack: {
      enabled: { type: Boolean, default: false },
      webhookUrl: { type: String }
    }
  },

  // Business Hours
  businessHours: {
    timezone: { type: String, default: 'Asia/Kolkata' },
    workingDays: {
      type: [Number],
      default: [1, 2, 3, 4, 5, 6]
    },
    startTime: { type: String, default: '09:00' },
    endTime: { type: String, default: '18:00' }
  },

  // Auto-response settings
  autoResponse: {
    enabled: { type: Boolean, default: true },
    messageTemplate: {
      type: String,
      default: 'Thank you {{name}} for your interest in {{serviceInterest}}. We will get back to you shortly!'
    }
  },

  // Email Auto-Reply (SLA safety net).
  // When a customer emails us and no human replies within `thresholdMinutes`,
  // the system sends a polite holding message so the lead knows we saw it.
  // Deliberately narrow — commits to nothing, just acknowledges + sets an
  // expectation. Real AI-generated answers are a follow-up (behind an
  // explicit flag) because hallucinations on outbound customer email are
  // brand-damaging in a way inbound triage isn't.
  emailAutoReply: {
    enabled: { type: Boolean, default: false },
    thresholdMinutes: { type: Number, default: 5, min: 1, max: 240 },
    template: {
      type: String,
      default:
        'Hi {{name}},\n\nThanks for your email — we\'ve got your message and someone from {{businessName}} will get back with a detailed answer shortly.\n\nIf it\'s urgent, feel free to reply here or reach us on WhatsApp.\n\nBest,\n{{businessName}} Team',
    },
    // Guardrails — every one prevents a certain type of embarrassment.
    guardrails: {
      // Skip auto-reply outside business hours — customer expects delay
      // then anyway, so a "we'll get back to you" mid-night looks weird.
      businessHoursOnly: { type: Boolean, default: true },
      // Skip if the incoming message contains any of these strings (case-insensitive).
      // Angry/sensitive words → don't auto-reply, escalate to human.
      skipKeywords: {
        type: [String],
        default: ['angry', 'refund', 'cancel', 'complaint', 'lawyer', 'sue', 'terrible', 'awful'],
      },
      // Only auto-reply once per conversation. Prevents infinite AI-vs-customer ping-pong.
      onePerConversation: { type: Boolean, default: true },
    },
    lastRunAt: { type: Date },
    totalSent: { type: Number, default: 0 },
  },

  // Leak Radar (Leak Guard) — finds enquiries that are slipping and queues them
  // for the team. Off until the owner turns it on. Rules: lib/leak/rules.js.
  leakGuard: {
    enabled: { type: Boolean, default: false },
    enabledAt: { type: Date },
    firstReplySlaMinutes: { type: Number, default: 60, min: 1, max: 10080 },
    waitingSlaHours: { type: Number, default: 4, min: 0.25, max: 720 },
    followUpGraceHours: { type: Number, default: 24, min: 0, max: 720 },
    stallDays: { type: Number, default: 14, min: 1, max: 365 },
    minAttemptsBeforeLost: { type: Number, default: 2, min: 1, max: 50 },
    businessHours: {
      enabled: { type: Boolean, default: true },
      startHour: { type: Number, default: 9, min: 0, max: 23 },
      endHour: { type: Number, default: 19, min: 1, max: 24 },
      days: { type: [Number], default: [1, 2, 3, 4, 5, 6] },
      tzOffsetMinutes: { type: Number, default: 330 },
    },
    // Owner's own numbers; only used for the clearly-labelled "estimated at risk".
    avgDealValue: { type: Number, default: 0, min: 0 },
    conversionPct: { type: Number, default: 0, min: 0, max: 100 },
    // Share of leaks kept out of the queue as a comparison group, so the
    // Recovery Ledger can show what Leak Radar changed. 0 shows everything.
    holdoutPct: { type: Number, default: 20, min: 0, max: 50 },
    digest: {
      enabled: { type: Boolean, default: true },
      recipients: { type: [String], default: [] }, // empty = the business owner
      lastSentAt: { type: Date },
    },
    lastScanAt: { type: Date },
    lastScanStats: { type: mongoose.Schema.Types.Mixed },
  },

  // Website Chatbot Widget
  chatbot: {
    enabled: { type: Boolean, default: true },
    published: { type: Boolean, default: false },
    appearance: {
      primaryColor: { type: String, default: '#0f766e' },
      position: { type: String, enum: ['left', 'right'], default: 'right' },
      botName: { type: String, default: 'Support' },
      subtitle: { type: String, default: 'Typically replies in a few minutes' },
      showBranding: { type: Boolean, default: true }
    },
    messages: {
      greeting: { type: String, default: 'Hi there! 👋 Welcome to our site. May I know your name?' },
      thankYou: { type: String, default: 'Thank you! Our team will contact you shortly.' },
      offlineMessage: { type: String, default: 'We are currently away. Leave your details and we will get back to you.' }
    },
    flow: {
      collectEmail: { type: Boolean, default: true },
      collectPhone: { type: Boolean, default: true },
      askSupportType: { type: Boolean, default: true },
      aiEnabled: { type: Boolean, default: false },
      questions: {
        type: [String],
        default: [
          'What services are you primarily interested in?',
          'How did you hear about us?',
          'What is your estimated budget for this project?',
          'How soon are you looking to get started?'
        ]
      }
    },
    stats: {
      impressions: { type: Number, default: 0 },
      conversationsStarted: { type: Number, default: 0 },
      leadsCaptured: { type: Number, default: 0 }
    },
    lastPublishedAt: { type: Date }
  },

  // Call Automation Settings
  callAutomation: {
    enabled: { type: Boolean, default: true },
    voiceId: { type: String, default: 'en-US-Neural2-F' },
    recordCalls: { type: Boolean, default: false },
    maxDurationSeconds: { type: Number, default: 60 },
    greetingMessage: { type: String, default: 'Hello, I am the AI assistant for {{businessName}}.' },
    enableSmsFollowup: { type: Boolean, default: true },

    telephony: {
      provider: { type: String, enum: ['vapi', 'retell', 'twilio'], default: 'vapi' },
      apiKey: { type: String, select: false },
      assistantId: { type: String },
      phoneNumberId: { type: String },
      twimlAppSid: { type: String },
      apiSecret: { type: String, select: false }
    }
  },

  // Phase 4 — AI Platform settings
  ai: {
    enabled: { type: Boolean, default: true },
    tone: { type: String, enum: ['professional', 'friendly', 'formal', 'casual'], default: 'professional' },
    personality: { type: String, default: 'helpful sales advisor' },
    languages: { type: [String], default: ['en', 'hi'] },
    customInstructions: { type: String, default: '' },
    confidenceThreshold: { type: Number, default: 0.6, min: 0, max: 1 },
    handoffEnabled: { type: Boolean, default: true },
    handoffKeywords: { type: [String], default: ['human', 'agent', 'call me', 'speak to someone'] },
    workingHoursOnly: { type: Boolean, default: false },
    escalationRules: { type: String, default: '' },
    model: { type: String, default: 'llama-3.1-8b-instant' },
    agentEnabled: { type: Boolean, default: false },
    replyAssistEnabled: { type: Boolean, default: true },
    /** Bring-Your-Own-Key: a client can run AI features on their OWN LLM
     *  account instead of the platform's shared provider. 'platform' uses our
     *  keys; 'openai' uses the client's key/model/endpoint below. The key is
     *  encrypted at rest (lib/encryption) and never returned to the client. */
    // 'grok' = xAI Grok with the client's own key (OpenAI-compatible API at api.x.ai).
    provider: { type: String, enum: ['platform', 'openai', 'grok'], default: 'platform' },
    apiKey: { type: String, select: false },
    replyModel: { type: String, default: '' },
    baseUrl: { type: String, default: '' },
    /** When true, the AI auto-replies to incoming WhatsApp messages from the
     *  knowledge base instead of only suggesting a reply to the agent. */
    whatsappAutoReply: { type: Boolean, default: false },
  },

  /** CRM pipeline, messaging templates, and automation toggles */
  crm: {
    type: mongoose.Schema.Types.Mixed,
    default: () => ({}),
  },
}, { _id: false });

const IntegrationCredentialsSchema = new mongoose.Schema({
  whatsapp: {
    enabled: { type: Boolean, default: false },
    provider: { type: String, enum: ['meta', 'interakt'], default: 'meta' },
    apiKey: { type: String }, // Used as Access Token for Meta
    interaktApiKey: { type: String },
    phoneNumberId: { type: String },
    businessAccountId: { type: String },
    // Meta App ID that owns this WABA. Required for the Resumable Upload API
    // used when submitting media (image/video/document) headers for template review.
    appId: { type: String },
    appSecret: { type: String },
    verifyToken: { type: String },
    lastVerified: { type: Date },
    // Refreshed from Meta by "Sync status" (test-whatsapp route) and shown on the WhatsApp settings screen.
    // They must be declared: undeclared fields are stored but invisible to `wa.qualityRating`, so the screen showed "Unknown".
    qualityRating: { type: String },   // GREEN | YELLOW | RED | UNKNOWN
    displayNumber: { type: String },   // e.g. "+91 63669 66120"
    // How the number was connected: 'manual' (pasted credentials), 'embedded' (Meta Embedded Signup)
    // or 'coexistence' (Embedded Signup keeping the WhatsApp Business app on the phone).
    connectionType: { type: String, enum: ['manual', 'embedded', 'coexistence'] },
    // Two-step verification PIN we set when registering an embedded-signup number. ENCRYPTED at rest.
    twoStepPin: { type: String },
    verifiedName: { type: String },
    connectedAt: { type: Date }
  },

  email: {
    enabled: { type: Boolean, default: false },
    provider: { type: String, enum: ['smtp', 'sendgrid', 'mailgun', 'ses'] },
    host: { type: String },
    port: { type: Number },
    username: { type: String },
    password: { type: String },
    fromEmail: { type: String },
    fromName: { type: String },
    lastVerified: { type: Date }
  },

  sms: {
    enabled: { type: Boolean, default: false },
    provider: { type: String },
    apiKey: { type: String }
  },

  facebookAds: {
    enabled: { type: Boolean, default: false },
    pageId: { type: String },
    accessToken: { type: String }, // Page Access Token
    verifyToken: { type: String },
    appId: { type: String },
    appSecret: { type: String },
    adAccountId: { type: String },
    lastVerified: { type: Date }
  },

  // Cloud telephony (Exotel). Click-to-call, inbound/missed-call logging and recordings —
  // see lib/telephony/exotel.js + lib/telephony/callLog.js. Keys and the webhook token are
  // ENCRYPTED at rest and never returned to the client.
  exotel: {
    enabled: { type: Boolean, default: false },
    accountSid: { type: String },
    apiKey: { type: String, select: false },
    apiToken: { type: String, select: false },
    subdomain: { type: String, enum: ['api.exotel.com', 'api.in.exotel.com'], default: 'api.exotel.com' },
    exophones: [{ type: String }],
    defaultExophone: { type: String },
    recordCalls: { type: Boolean, default: true },
    webhookToken: { type: String, select: false },
    agents: [{
      userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      phone: { type: String },
    }],
    connectedAt: { type: Date },
    lastVerifiedAt: { type: Date },
    lastEventAt: { type: Date },
  },

  instagram: {
    enabled: { type: Boolean, default: false },
    pageId: { type: String },
    igUserId: { type: String },
    username: { type: String },
    accessToken: { type: String },
    // Instagram app secret (Instagram API with Instagram Login). Meta signs this
    // app's webhooks with it; without it inbound Instagram events are rejected.
    // ENCRYPTED at rest, never returned to the client.
    appSecret: { type: String },
    // Per-business webhook verify token (lib/instagram/verifyToken.js), ENCRYPTED at rest.
    verifyToken: { type: String },
    profilePicture: { type: String },
    // 'manual' (pasted token) or 'oauth' (Instagram Business Login). OAuth tokens last 60 days and are refreshed by the scheduler.
    connectionType: { type: String, enum: ['manual', 'oauth'] },
    tokenExpiresAt: { type: Date },
    scopes: [{ type: String }],
    lastSyncAt: { type: Date },
    lastVerified: { type: Date },
    // Set when the owner disconnects Instagram. While set, NO Instagram API call is made for this business
    // (getInstagramToken returns nothing, so the facebookAds fallback token can't be used either). Cleared on reconnect.
    disconnectedAt: { type: Date },
    webhookStatus: { type: String, enum: ['active', 'pending', 'error'], default: 'pending' },
    // Channel-level AI switch. When true, this channel's auto-reply DMs are
    // AI-generated by default (a rule can still force static/AI via replyMode).
    aiReplyEnabled: { type: Boolean, default: false },
    // Which comments become leads: 'matched' (default — only comments that trigger
    // an automation) or 'all'. NO schema default so an unset value means 'matched'
    // via lib/automation/commentMatch.js#commentLeadMode.
    commentLeadMode: { type: String, enum: ['matched', 'all'] },
    // Keyword → auto-response rules for comments on posts/reels. When a comment
    // matches a rule's keyword, we post a public reply and/or send the
    // commenter a DM automatically. See lib/instagram/commentAutomation.js.
    commentAutomations: [{
      id: { type: String },
      name: { type: String },                                   // optional label
      keywords: [{ type: String }],                             // any-of match
      // 'any' = every comment triggers (no keyword needed)
      matchType: { type: String, enum: ['contains', 'exact', 'any'], default: 'contains' },
      // Post scope: 'all' | 'specific' | 'next'. Deliberately NO schema default —
      // rules saved before scopes existed derive it (mediaId set ⇒ specific). See
      // lib/automation/postScope.js.
      scope: { type: String, enum: ['all', 'specific', 'next'] },
      mediaId: { type: String },                                // chosen/attached post; '' = none yet
      mediaThumb: { type: String },                             // preview shown in the settings UI
      mediaCaption: { type: String },
      mediaPermalink: { type: String },
      appliesFrom: { type: Date },                              // 'next' scope: only posts published after this
      publicReply: { type: String },                            // reply under the comment
      dmMessage: { type: String },                              // DM to the commenter
      // 'auto' = follow the channel's aiReplyEnabled switch. 'static' = always
      // send dmMessage (with {spintax}/||| variation). 'ai' = always generate a
      // context-aware DM per commenter via the LLM. See lib/ai/autoReply.js.
      replyMode: { type: String, enum: ['auto', 'static', 'ai'], default: 'auto' },
      aiInstruction: { type: String },                          // optional persona/guidance for AI mode
      enabled: { type: Boolean, default: true },
      triggeredCount: { type: Number, default: 0 },
      createdAt: { type: Date, default: Date.now },
    }],
    // DM auto-reply rules: when someone DMs the account, reply automatically —
    // to a keyword, or to any message (with a per-conversation cool-down so a chatty
    // customer gets one auto-reply, not one per message). Fixed text or AI-written.
    // See lib/instagram/dmAutomation.js and lib/automation/dmRules.js.
    dmAutomations: [{
      id: { type: String },
      name: { type: String },
      trigger: { type: String, enum: ['keyword', 'any'], default: 'keyword' },
      keywords: [{ type: String }],
      matchType: { type: String, enum: ['contains', 'exact'], default: 'contains' },
      replyMode: { type: String, enum: ['static', 'ai'], default: 'static' },
      message: { type: String },                                // fixed reply ({a|b} / ||| variations)
      aiInstruction: { type: String },                          // guidance for AI replies
      cooldownMinutes: { type: Number, default: 720 },          // 'any' rules: min gap per conversation
      enabled: { type: Boolean, default: true },
      triggeredCount: { type: Number, default: 0 },
      createdAt: { type: Date, default: Date.now },
      updatedAt: { type: Date },
    }],
  },

  // Facebook Page — Messenger DMs + post-comment automation. Kept as its own
  // block (parallel to `instagram`) so a business can enable Facebook on its own
  // without touching Instagram/WhatsApp/lead-ads. `facebookAds` above stays the
  // lead-ads integration; this is the messaging/comments channel.
  facebook: {
    enabled: { type: Boolean, default: false },
    pageId: { type: String },                                   // FB Page id = webhook entry.id
    pageName: { type: String },
    accessToken: { type: String },                              // Page Access Token, ENCRYPTED at rest
    appSecret: { type: String },                                // Meta app secret that signs this Page's webhooks, ENCRYPTED at rest
    lastVerified: { type: Date },
    webhookStatus: { type: String, enum: ['active', 'pending', 'error'], default: 'pending' },
    // Per-feature toggles so a client can turn on exactly what they want.
    messengerAutoReply: { type: Boolean, default: false },      // reserved for a future SLA-style auto-reply
    aiReplyEnabled: { type: Boolean, default: false },          // channel-level AI switch (see instagram.aiReplyEnabled)
    commentLeadMode: { type: String, enum: ['matched', 'all'] }, // see instagram.commentLeadMode
    // Same shape as instagram.commentAutomations — keyword rules for comments
    // on the Page's posts. See lib/facebook/commentAutomation.js.
    commentAutomations: [{
      id: { type: String },
      name: { type: String },
      keywords: [{ type: String }],
      matchType: { type: String, enum: ['contains', 'exact'], default: 'contains' },
      scope: { type: String, enum: ['all', 'specific', 'next'] }, // see instagram.commentAutomations
      mediaId: { type: String },                                // chosen/attached post_id; '' = none yet
      mediaThumb: { type: String },
      mediaCaption: { type: String },
      mediaPermalink: { type: String },
      appliesFrom: { type: Date },
      publicReply: { type: String },
      dmMessage: { type: String },                              // private reply to the commenter
      replyMode: { type: String, enum: ['auto', 'static', 'ai'], default: 'auto' },
      aiInstruction: { type: String },
      enabled: { type: Boolean, default: true },
      triggeredCount: { type: Number, default: 0 },
      createdAt: { type: Date, default: Date.now },
    }],
  },

  // Bring-Your-Own-Razorpay — each business connects their own Razorpay
  // account. Money moves directly from customer's card/UPI to the
  // business's bank via Razorpay, never through LFG. That keeps LFG out of
  // Payment Aggregator (PA) licence territory: we generate links using
  // their keys, we never hold funds. keySecret is stored encrypted at rest
  // (see lib/encryption.js — same pattern as Meta apiKey).
  razorpay: {
    enabled: { type: Boolean, default: false },
    keyId: { type: String, trim: true },       // rzp_live_… or rzp_test_… — public-ish, ok in cleartext
    keySecret: { type: String },               // ENCRYPTED at rest by lib/encryption before save
    webhookSecret: { type: String },           // for the optional /api/webhooks/razorpay auto-reconciliation
    lastVerified: { type: Date }
  }
}, { _id: false });

const BusinessSchema = new mongoose.Schema({
  // Business Identity
  businessName: {
    type: String,
    required: [true, 'Business name is required'],
    trim: true
  },
  industry: {
    type: String,
    trim: true
  },
  website: {
    type: String,
    trim: true
  },
  logo: {
    type: String
  },

  // Bill-header / customer-facing info. Set once in Settings → Bill Header,
  // auto-rendered on every bill PDF. Address is a single string (multi-line
  // via \n) rather than structured (street/city/state/pin) — small businesses
  // want to type it the way they say it, and the PDF just prints it verbatim.
  phone: { type: String, trim: true },
  email: { type: String, trim: true, lowercase: true },
  address: { type: String, trim: true },
  gstin: { type: String, trim: true, uppercase: true },

  // Invoice signature block — a company stamp/seal image plus the signatory's
  // name and designation. Rendered above the "Authorised Signatory" line on
  // every bill PDF. Optional; the block falls back to the business name.
  billStampUrl: { type: String, trim: true },
  billSignatoryName: { type: String, trim: true },
  billSignatoryTitle: { type: String, trim: true },

  // Per-year sequence counter for Bill numbers (e.g. billCounter.2026 = 3).
  // Must be declared here — an undeclared path is silently dropped by
  // Mongoose's strict mode, which would make every $inc a no-op and every
  // generated bill number collide on the unique index.
  billCounter: { type: mongoose.Schema.Types.Mixed, default: {} },


  // Ownership
  ownerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },

  // Subscription & Plan
  plan: {
    type: String,
    enum: BUSINESS_PLAN_ENUM,
    default: 'free'
  },
  planStartDate: {
    type: Date,
    default: Date.now
  },
  planEndDate: {
    type: Date
  },

  // Quotas (based on plan)
  quotas: {
    maxForms: { type: Number, default: 1 },
    maxTeamMembers: { type: Number, default: 1 },
    maxAutomationRules: { type: Number, default: 3 },
    maxLeadsPerMonth: { type: Number, default: 100 }
  },

  // Usage Tracking
  usage: {
    formsCreated: { type: Number, default: 0 },
    leadsThisMonth: { type: Number, default: 0 },
    lastResetDate: { type: Date, default: Date.now }
  },

  // Settings & Configuration
  settings: {
    type: BusinessSettingsSchema,
    default: () => ({})
  },

  // Revenue Intelligence Configuration
  revenueConfig: {
    type: RevenueConfigSchema,
    default: null
  },

  // Revenue Intelligence Active Flag
  revenueIntelligenceActive: {
    type: Boolean,
    default: false
  },

  // Integration Credentials (encrypted)
  integrationCredentials: {
    type: IntegrationCredentialsSchema,
    default: () => ({})
  },

  // Integration Health & Status Tracking
  integrationHealth: {
    email: {
      status: { type: String, enum: ['healthy', 'degraded', 'failing', 'unknown'], default: 'unknown' },
      lastSuccessAt: Date,
      lastError: String
    },
    whatsapp: {
      status: { type: String, enum: ['healthy', 'degraded', 'failing', 'unknown'], default: 'unknown' },
      lastSuccessAt: Date,
      lastError: String
    },
    webhooks: {
      status: { type: String, enum: ['active', 'error', 'inactive'], default: 'inactive' },
      lastSuccessAt: Date,
      lastError: String,
      totalCount: { type: Number, default: 0 }
    }
  },

  // API & Webhook Security
  // NOTE: uniqueness enforced via partial indexes at the bottom of this file,
  // not `sparse` (sparse still indexes explicit null → duplicate-key crashes).
  apiKey: {
    type: String
  },
  webhookSecret: {
    type: String
  },

  // Onboarding Status
  onboardingComplete: {
    type: Boolean,
    default: false
  },
  onboardingStep: {
    type: String,
    enum: ['business_details', 'first_form', 'integration_setup', 'automation_setup', 'completed'],
    default: 'business_details'
  },

  // Status
  status: {
    type: String,
    enum: ['active', 'suspended', 'cancelled'],
    default: 'active'
  },

  // Account freeze — a hard, admin-only kill switch independent of `plan` or
  // `status`. When true, the entire /automation app is disabled for this
  // business (see AccessControl.js) regardless of what plan they're on —
  // used for e.g. non-payment, until the team manually renews/unfreezes.
  frozen: {
    type: Boolean,
    default: false
  },
  frozenReason: {
    type: String,
    trim: true
  },
  frozenAt: {
    type: Date
  },

  // Billing
  billingEmail: {
    type: String,
    trim: true,
    lowercase: true
  },

  // Metadata
  metadata: {
    type: Map,
    of: mongoose.Schema.Types.Mixed
  },

  /** Admin overrides — boolean flags per feature (omit = plan default) */
  featureFlags: {
    type: mongoose.Schema.Types.Mixed,
    default: () => ({})
  }
}, {
  timestamps: true
});

// Indexes
BusinessSchema.index({ ownerId: 1 });
BusinessSchema.index({ status: 1 });
BusinessSchema.index({ plan: 1 });
BusinessSchema.index({ 'integrationCredentials.whatsapp.phoneNumberId': 1 }, { sparse: true });
BusinessSchema.index(
  { 'integrationCredentials.whatsapp.businessAccountId': 1 },
  {
    partialFilterExpression: { 'integrationCredentials.whatsapp.businessAccountId': { $type: 'string' } },
  }
);
BusinessSchema.index({ 'integrationCredentials.facebookAds.pageId': 1 }, { sparse: true });
BusinessSchema.index({ 'integrationCredentials.instagram.pageId': 1 }, { sparse: true });
BusinessSchema.index({ 'integrationCredentials.facebook.pageId': 1 }, { sparse: true });
// Partial (not sparse) so many businesses with null apiKey/webhookSecret don't collide.
BusinessSchema.index({ apiKey: 1 }, { unique: true, partialFilterExpression: { apiKey: { $type: 'string' } } });
BusinessSchema.index({ webhookSecret: 1 }, { unique: true, partialFilterExpression: { webhookSecret: { $type: 'string' } } });

// Methods
BusinessSchema.methods.generateApiKey = function () {
  this.apiKey = 'lfg_biz_' + crypto.randomBytes(32).toString('hex');
  return this.apiKey;
};

BusinessSchema.methods.generateWebhookSecret = function () {
  this.webhookSecret = 'wh_sec_' + crypto.randomBytes(32).toString('hex');
  return this.webhookSecret;
};

BusinessSchema.methods.canCreateForm = function () {
  if (isUnlimitedPlan(this.plan)) return true;
  return this.usage.formsCreated < this.quotas.maxForms;
};

BusinessSchema.methods.canCreateAutomationRule = function () {
  return true;
};

BusinessSchema.methods.incrementLeadCount = function () {
  const now = new Date();
  const lastReset = new Date(this.usage.lastResetDate);

  if (now.getMonth() !== lastReset.getMonth() || now.getFullYear() !== lastReset.getFullYear()) {
    this.usage.leadsThisMonth = 0;
    this.usage.lastResetDate = now;
  }

  this.usage.leadsThisMonth += 1;
};

BusinessSchema.methods.hasReachedLeadLimit = function () {
  if (isUnlimitedPlan(this.plan)) return false;
  return this.usage.leadsThisMonth >= this.quotas.maxLeadsPerMonth;
};

// Revenue Intelligence Helper Methods
BusinessSchema.methods.calculateLeadValue = function (leadSource) {
  if (!this.revenueConfig || !this.revenueIntelligenceActive) {
    return this.revenueConfig?.avgDealValue?.typical || 0;
  }

  // Find source weight
  const source = this.revenueConfig.sources.find(s =>
    s.name.toLowerCase() === leadSource?.toLowerCase()
  );

  const sourceWeight = source ? source.weight : 0.5;
  const baseValue = this.revenueConfig.avgDealValue.typical;

  return baseValue * sourceWeight;
};

BusinessSchema.methods.isWithinWorkingHours = function (timestamp) {
  if (!this.revenueConfig) return true;

  const date = new Date(timestamp);
  const day = date.getDay();
  const time = date.toTimeString().slice(0, 5); // HH:MM format

  const workingDays = this.revenueConfig.workingHours.days;
  const startTime = this.revenueConfig.workingHours.startTime;
  const endTime = this.revenueConfig.workingHours.endTime;

  if (!workingDays.includes(day)) return false;
  if (time < startTime || time > endTime) return false;

  return true;
};

BusinessSchema.methods.getEstimatedConversionRate = function (leadSource) {
  if (!this.revenueConfig) {
    return this.revenueConfig?.conversionRate?.avg || 10;
  }

  const source = this.revenueConfig.sources.find(s =>
    s.name.toLowerCase() === leadSource?.toLowerCase()
  );

  return source?.avgConversion || this.revenueConfig.conversionRate.avg;
};

// A NEW business must not message its customers on its own until the owner turns a message on. Existing documents are
// never touched by this hook (isNew only), and for them an unset toggle keeps meaning "on".
BusinessSchema.pre('validate', function () {
  if (!this.isNew) return;
  if (!this.settings) this.settings = {};
  this.set('settings.crm', withNewBusinessMessageDefaults(this.settings.crm));
});

// Update quotas when plan changes (admin can override quotas directly in DB)
BusinessSchema.pre('save', async function () {
  if (this.isModified('plan')) {
    applyPlanQuotas(this, this.plan);
  }
});

export default mongoose.models.Business || mongoose.model('Business', BusinessSchema);