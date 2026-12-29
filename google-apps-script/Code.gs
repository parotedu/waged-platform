/**
 * =============================================================================
 * Waged Platform (منصة واجد) — Complete Google Apps Script Backend v4.0
 * Database: Private Google Sheet (never shared publicly!)
 * Frontend: GitHub Pages (https://parotedu.github.io/waged-platform/)
 * =============================================================================
 *
 * v4.0 FEATURES:
 * - 15-day automatic FREE TRIAL on Business plan for every new signup
 * - Clear plan matrix: Free (2 prints total, NO Telegram bot, NO pro studio, QR paused after trial)
 *                      Pro (15 active QR, unlimited prints, Telegram bot, Lost Mode)
 *                      Business (unlimited QR, batch 6x print, Telegram bot, priority support)
 * - Soft Delete (deleted = true, deleted_at) — QR codes & history preserved for restore/resubscribe
 * - Platform-only Printing (print_prepare + print_commit server quota + PrintLogs)
 * - Secure Telegram BotFather linking (/start -> single-use 10-min code -> paste in account)
 * - Complete Referral Codes system (personal user codes + admin campaign codes, server-side discount,
 *   anti-fraud self-referral block, rewards ONLY after admin approves real InstaPay payment)
 * - Granular Admin controls (toggle any feature/lock/QR/account/prints per user + AdminAuditLogs)
 * - Backward-compatible `migrateWagedSheet()` for upgrading existing Google Sheets safely
 *
 * SETUP / UPGRADE:
 * 1. Paste this entire file into Extensions > Apps Script > Code.gs and save.
 * 2. Run `setupWagedSheet` (safe on existing sheets — auto-migrates new columns & sheets!).
 * 3. Script Properties (Project Settings > Script Properties):
 *    - SUPER_ADMIN_EMAIL (default: admin@waged.app)
 *    - SUPER_ADMIN_PASSWORD (required for first-time seed, min 8 chars!)
 *    - INSTAPAY_NUMBER (default: 01557527365)
 *    - APP_URL (e.g. https://parotedu.github.io/waged-platform)
 *    - TELEGRAM_BOT_TOKEN (from @BotFather)
 *    - TELEGRAM_BOT_USERNAME (without @)
 *    - WEB_APP_URL (your deployed /exec URL, needed by setupTelegramWebhook)
 * 4. Deploy > Manage deployments > Edit > Version: New version > Deploy.
 * 5. (Optional, once TELEGRAM_BOT_TOKEN & WEB_APP_URL are set) Run `setupTelegramWebhook`.
 */

var SHEET_NAMES = {
  USERS: 'Users',
  ITEMS: 'Items',
  SCANS: 'Scans',
  CHATS: 'Chats',
  MESSAGES: 'Messages',
  REQUESTS: 'SubscriptionRequests',
  LOGS: 'SubscriptionLogs',
  REFERRALS: 'Referrals',
  REFERRAL_REDEMPTIONS: 'ReferralRedemptions',
  TG_CODES: 'TelegramLinkCodes',
  PRINT_LOGS: 'PrintLogs',
  AUDIT_LOGS: 'AdminAuditLogs'
};

var SCHEMAS = {
  Users: [
    'id', 'name', 'email', 'password_hash', 'salt', 'phone', 'role',
    'plan_id', 'subscription_status', 'subscription_expires_at',
    'telegram_chat_id', 'telegram_link_token', 'created_at',
    // v4.0 additions (auto-migrated safely onto existing sheets)
    'trial_used', 'print_count', 'extra_prints', 'referral_code',
    'referred_by_code', 'account_status', 'feature_overrides'
  ],
  Items: [
    'id', 'user_id', 'public_code', 'name', 'category', 'custom_message',
    'status', 'require_location', 'created_at',
    // v4.0 soft-delete additions
    'deleted', 'deleted_at'
  ],
  Scans: ['id', 'item_id', 'session_id', 'latitude', 'longitude', 'accuracy', 'created_at'],
  Chats: ['id', 'item_id', 'session_id', 'unread_owner', 'created_at', 'updated_at'],
  Messages: ['id', 'chat_id', 'sender_type', 'message', 'lat', 'lng', 'created_at'],
  SubscriptionRequests: [
    'id', 'user_id', 'plan_id', 'billing_cycle', 'amount', 'currency',
    'payment_method', 'target_number', 'sender_account', 'reference_note',
    'status', 'admin_note', 'reviewed_by', 'reviewed_at', 'created_at',
    // v4.0 referral discount snapshot
    'original_amount', 'discount_percent', 'referral_code'
  ],
  SubscriptionLogs: ['id', 'user_id', 'plan_id', 'amount', 'currency', 'billing_cycle', 'status', 'reference_code', 'created_at'],
  Referrals: [
    'id', 'code', 'type', 'owner_user_id', 'discount_percent',
    'referee_bonus_days', 'referrer_bonus_days', 'max_uses', 'uses_count',
    'expires_at', 'active', 'notes', 'created_by', 'created_at'
  ],
  ReferralRedemptions: [
    'id', 'referral_code', 'referrer_user_id', 'referred_user_id',
    'status', 'discount_percent', 'referee_bonus_days', 'referrer_bonus_days',
    'rewarded_at', 'created_at'
  ],
  TelegramLinkCodes: [
    'id', 'code', 'telegram_chat_id', 'telegram_username',
    'expires_at', 'used', 'used_by_user_id', 'created_at'
  ],
  PrintLogs: ['id', 'user_id', 'item_id', 'sticker_type', 'sticker_theme', 'sheet_count', 'created_at'],
  AdminAuditLogs: ['id', 'admin_user_id', 'target_user_id', 'action', 'details', 'created_at']
};

var TRIAL_DAYS = 15;
var FREE_MAX_PRINTS = 2;
var FREE_MAX_SAVED_ITEMS = 2;
var DEFAULT_USER_REFERRAL_DISCOUNT = 10;
var DEFAULT_REFEREE_BONUS_DAYS = 3;
var DEFAULT_REFERRER_BONUS_DAYS = 10;
var TG_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
var ALLOWED_CATEGORIES = ['car', 'laptop', 'bag', 'keys', 'pet', 'other'];

var PLANS = {
  free: {
    id: 'free',
    name: 'الباقة المجانية',
    badge: 'بعد التجربة',
    priceMonthly: 0,
    priceYearly: 0,
    currency: 'ج.م',
    maxItems: 0,           // Active QR codes paused when trial/paid expires!
    maxSavedItems: FREE_MAX_SAVED_ITEMS,
    maxPrints: FREE_MAX_PRINTS,
    maxScansView: 15,
    features: [
      'طباعة QR من المنصة مرتين فقط',
      'حفظ رموزك بأمان دون حذفها عند انتهاء الاشتراك',
      'استقبال الرسائل متوقف لحين الاشتراك',
      'بدون بوت تليجرام (مقفول)',
      'قالب طباعة أساسي واحد فقط'
    ],
    lockedFeatures: [
      'تنبيهات بوت تليجرام الفورية',
      'تفعيل رموز QR لاستقبال المسح والرسائل',
      'طباعة غير محدودة بكل الألوان والقوالب',
      'وضع الطوارئ والمفقودات العاجل'
    ],
    capabilities: {
      telegramAlerts: false,
      printStudioPro: false,
      lostMode: false,
      unlimitedPrints: false,
      batchPrint: false,
      webhookAlerts: false
    }
  },
  pro: {
    id: 'pro',
    name: 'الباقة الاحترافية',
    badge: 'الأكثر طلباً',
    priceMonthly: 49,
    priceYearly: 470,
    currency: 'ج.م',
    maxItems: 15,
    maxSavedItems: 15,
    maxPrints: 999999,
    maxScansView: 500,
    features: [
      'حتى 15 رمز QR نشط للسيارات والمقتنيات',
      'طباعة غير محدودة من المنصة بكل الألوان والقوالب',
      'ربط بوت تليجرام الفوري بكود آمن',
      'وضع الطوارئ والمفقودات العاجل',
      'سجل مواقع جغرافية موسّع (500 عملية)',
      'كود إحالة شخصي يربحك +10 أيام عن كل صديق'
    ],
    lockedFeatures: [
      'رموز QR غير محدودة للأساطيل والشركات',
      'طباعة مجمّعة حتى 6 ملصقات بالصفحة'
    ],
    capabilities: {
      telegramAlerts: true,
      printStudioPro: true,
      lostMode: true,
      unlimitedPrints: true,
      batchPrint: false,
      webhookAlerts: true
    }
  },
  business: {
    id: 'business',
    name: 'باقة الأعمال والأساطيل',
    badge: 'تجربة 15 يوم مجاناً',
    priceMonthly: 199,
    priceYearly: 1900,
    currency: 'ج.م',
    maxItems: 10000,
    maxSavedItems: 10000,
    maxPrints: 999999,
    maxScansView: 10000,
    features: [
      'رموز QR غير محدودة للأساطيل والموظفين',
      'طباعة مجمّعة غير محدودة حتى 6 ملصقات بالصفحة',
      'بوت تليجرام الفوري + وضع المفقودات العاجل',
      'سجل مواقع جغرافية غير محدود',
      'كود إحالة شخصي + أولوية دعم فني مخصصة'
    ],
    lockedFeatures: [],
    capabilities: {
      telegramAlerts: true,
      printStudioPro: true,
      lostMode: true,
      unlimitedPrints: true,
      batchPrint: true,
      webhookAlerts: true
    }
  }
};

// =============================================================================
// 1. INITIAL SETUP, MIGRATION & CONFIG
// =============================================================================

function getProps_() {
  return PropertiesService.getScriptProperties();
}

function sanitizeCategory_(cat) {
  var c = String(cat || 'car').toLowerCase().trim();
  return ALLOWED_CATEGORIES.indexOf(c) !== -1 ? c : 'other';
}

function normalizeCode_(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').trim();
}

function generateClearCode_(prefix, len) {
  // Ambiguity-free alphabet (no 0/O, 1/I) powered by CSPRNG-seeded SHA-256 digest
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var seed = Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Date.now();
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
  var out = '';
  for (var i = 0; i < len; i++) {
    var b = bytes[i % bytes.length];
    if (b < 0) b += 256;
    if (i >= bytes.length) {
      bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed + ':' + i, Utilities.Charset.UTF_8);
      b = bytes[i % bytes.length];
      if (b < 0) b += 256;
    }
    out += chars.charAt(b % chars.length);
  }
  return prefix + out;
}

function getConfig_() {
  var p = getProps_();
  return {
    HMAC_SECRET: p.getProperty('HMAC_SECRET') || '',
    INSTAPAY_NUMBER: p.getProperty('INSTAPAY_NUMBER') || '01557527365',
    SUPER_ADMIN_EMAIL: (p.getProperty('SUPER_ADMIN_EMAIL') || 'admin@waged.app').toLowerCase().trim(),
    SUPER_ADMIN_PASSWORD: p.getProperty('SUPER_ADMIN_PASSWORD') || '',
    SUPER_ADMIN_NAME: p.getProperty('SUPER_ADMIN_NAME') || 'مدير النظام الرئيسي',
    APP_URL: (p.getProperty('APP_URL') || 'https://parotedu.github.io/waged-platform').replace(/\/$/, ''),
    WEB_APP_URL: (p.getProperty('WEB_APP_URL') || '').trim(),
    TELEGRAM_BOT_TOKEN: p.getProperty('TELEGRAM_BOT_TOKEN') || '',
    TELEGRAM_BOT_USERNAME: String(p.getProperty('TELEGRAM_BOT_USERNAME') || '').replace(/^@/, '').trim(),
    TG_WEBHOOK_SECRET: p.getProperty('TG_WEBHOOK_SECRET') || ''
  };
}

/**
 * Idempotent migration: creates missing sheets AND appends any new header columns
 * to existing sheets WITHOUT deleting or shifting existing rows!
 */
function migrateWagedSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SCHEMAS).forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    var desired = SCHEMAS[name];
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, desired.length).setValues([desired]);
      sheet.getRange(1, 1, 1, desired.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
      return;
    }
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, desired.length).setValues([desired]);
      sheet.getRange(1, 1, 1, desired.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
      return;
    }
    var lastCol = Math.max(1, sheet.getLastColumn());
    var existing = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
    var missing = desired.filter(function (h) { return existing.indexOf(h) === -1; });
    if (missing.length > 0) {
      var startCol = existing.length + 1;
      sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
      sheet.getRange(1, startCol, 1, missing.length).setFontWeight('bold');
    }
  });
  return { ok: true, message: 'تمت تهيئة وترحيل الجداول بنجاح' };
}

function setupWagedSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var p = getProps_();

  if (!p.getProperty('HMAC_SECRET')) {
    p.setProperty('HMAC_SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  }
  if (!p.getProperty('INSTAPAY_NUMBER')) {
    p.setProperty('INSTAPAY_NUMBER', '01557527365');
  }
  if (!p.getProperty('SUPER_ADMIN_EMAIL')) {
    p.setProperty('SUPER_ADMIN_EMAIL', 'admin@waged.app');
  }
  if (!p.getProperty('TG_WEBHOOK_SECRET')) {
    p.setProperty('TG_WEBHOOK_SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  }

  migrateWagedSheet();

  var sheet1 = ss.getSheetByName('Sheet1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 1) {
    ss.deleteSheet(sheet1);
  }

  var cfg = getConfig_();
  var users = readAll_(SHEET_NAMES.USERS);
  var hasSuper = users.some(function (u) { return u.role === 'super_admin'; });
  if (!hasSuper) {
    var existing = users.filter(function (u) { return String(u.email).toLowerCase() === cfg.SUPER_ADMIN_EMAIL; })[0];
    if (existing) {
      updateRow_(SHEET_NAMES.USERS, existing._row, { role: 'super_admin', plan_id: 'business', subscription_status: 'active', account_status: 'active' });
    } else {
      if (!cfg.SUPER_ADMIN_PASSWORD || cfg.SUPER_ADMIN_PASSWORD.length < 8) {
        throw new Error('Missing SUPER_ADMIN_PASSWORD in Project Settings > Script Properties (min 8 chars). Set it first, then re-run setupWagedSheet.');
      }
      var salt = Utilities.getUuid().replace(/-/g, '');
      var refCode = generateUniqueReferralCode_();
      var adminUser = insertRow_(SHEET_NAMES.USERS, {
        name: cfg.SUPER_ADMIN_NAME,
        email: cfg.SUPER_ADMIN_EMAIL,
        password_hash: hashPassword_(cfg.SUPER_ADMIN_PASSWORD, salt),
        salt: salt,
        phone: '',
        role: 'super_admin',
        plan_id: 'business',
        subscription_status: 'active',
        subscription_expires_at: '',
        telegram_chat_id: '',
        telegram_link_token: Utilities.getUuid().replace(/-/g, ''),
        created_at: new Date().toISOString(),
        trial_used: 1,
        print_count: 0,
        extra_prints: 0,
        referral_code: refCode,
        referred_by_code: '',
        account_status: 'active',
        feature_overrides: '{}'
      });
      ensureUserReferralRow_(adminUser);
    }
  }

  // Ensure every existing user has a referral code
  users = readAll_(SHEET_NAMES.USERS);
  for (var i = 0; i < users.length; i++) {
    if (!users[i].referral_code) {
      var code = generateUniqueReferralCode_();
      updateRow_(SHEET_NAMES.USERS, users[i]._row, { referral_code: code });
      users[i].referral_code = code;
    }
    if (!users[i].account_status) {
      updateRow_(SHEET_NAMES.USERS, users[i]._row, { account_status: 'active' });
    }
    ensureUserReferralRow_(users[i]);
  }

  var triggers = ScriptApp.getProjectTriggers();
  if (!triggers.some(function (t) { return t.getHandlerFunction() === 'syncExpiredSubscriptions'; })) {
    ScriptApp.newTrigger('syncExpiredSubscriptions').timeBased().everyHours(1).create();
  }

  Logger.log('Waged v4.0 Sheet setup & migration completed! Super Admin: ' + cfg.SUPER_ADMIN_EMAIL);
}

/**
 * One-click helper to register the Telegram Bot webhook with secret query param.
 * Requires TELEGRAM_BOT_TOKEN and WEB_APP_URL in Script Properties.
 */
function setupTelegramWebhook() {
  var cfg = getConfig_();
  if (!cfg.TELEGRAM_BOT_TOKEN) throw new Error('Set TELEGRAM_BOT_TOKEN in Script Properties first.');
  if (!cfg.WEB_APP_URL) throw new Error('Set WEB_APP_URL (your deployed /exec URL) in Script Properties first.');
  if (!cfg.TG_WEBHOOK_SECRET) {
    getProps_().setProperty('TG_WEBHOOK_SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
    cfg = getConfig_();
  }
  var webhookUrl = cfg.WEB_APP_URL + '?tg_secret=' + encodeURIComponent(cfg.TG_WEBHOOK_SECRET);
  var resp = UrlFetchApp.fetch('https://api.telegram.org/bot' + cfg.TELEGRAM_BOT_TOKEN + '/setWebhook', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ url: webhookUrl, allowed_updates: ['message'] }),
    muteHttpExceptions: true
  });
  Logger.log('setWebhook response: ' + resp.getContentText());
  return resp.getContentText();
}

// =============================================================================
// 2. HTTP ENTRYPOINTS (CORS-FREE text/plain JSON)
// =============================================================================

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) || 'health';
  if (action === 'health') {
    return jsonResponse_({
      ok: true,
      status: 'ok',
      db: 'google_sheets',
      platform: 'Waged (GAS)',
      version: '4.0.0',
      timestamp: new Date().toISOString()
    });
  }
  return jsonResponse_({ ok: false, error: 'Use POST requests with JSON payload.' });
}

function doPost(e) {
  var body = {};
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    body = JSON.parse(raw);
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'Invalid JSON payload' });
  }

  // Protected Telegram Bot Webhook entrypoint
  if (body.message && !body.action) {
    var cfg = getConfig_();
    var incomingSecret = (e && e.parameter && e.parameter.tg_secret) ? String(e.parameter.tg_secret) : '';
    if (!cfg.TG_WEBHOOK_SECRET || !safeEquals_(incomingSecret, cfg.TG_WEBHOOK_SECRET)) {
      return jsonResponse_({ ok: false, error: 'Unauthorized webhook', status: 403 });
    }
    var tgLock = LockService.getScriptLock();
    try {
      tgLock.waitLock(10000);
      handleTelegramUpdate_(body);
    } finally {
      try { tgLock.releaseLock(); } catch (ignore) {}
    }
    return jsonResponse_({ ok: true });
  }

  var action = String(body.action || '');
  var lock = null;
  var writeActions = {
    auth_signup: true,
    auth_update_profile: true,
    auth_change_password: true,
    auth_link_telegram_code: true,
    auth_unlink_telegram: true,
    subscription_request: true,
    subscription_downgrade: true,
    items_create: true,
    items_update: true,
    items_delete: true,
    print_commit: true,
    scan_record: true,
    chat_send: true,
    chat_delete: true,
    admin_approve_request: true,
    admin_reject_request: true,
    admin_extend_user: true,
    admin_expire_user: true,
    admin_set_user_plan: true,
    admin_update_user_controls: true,
    admin_toggle_item: true,
    admin_add_admin: true,
    admin_revoke_admin: true,
    admin_referral_create: true,
    admin_referral_toggle: true
  };

  try {
    if (writeActions[action]) {
      lock = LockService.getScriptLock();
      lock.waitLock(12000);
    }
    var result = dispatchAction_(action, body);
    return jsonResponse_(result);
  } catch (err) {
    var code = err.status || 400;
    return jsonResponse_({
      ok: false,
      error: err.message || 'حدث خطأ في الخادم',
      status: code,
      upgradeRequired: Boolean(err.upgradeRequired),
      featureLocked: err.featureLocked || null
    });
  } finally {
    if (lock) {
      try { lock.releaseLock(); } catch (ignore) {}
    }
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function fail_(msg, status, extra) {
  var err = new Error(msg);
  err.status = status || 400;
  if (extra && extra.upgradeRequired) err.upgradeRequired = true;
  if (extra && extra.featureLocked) err.featureLocked = extra.featureLocked;
  throw err;
}

// =============================================================================
// 3. ACTION ROUTER
// =============================================================================

function dispatchAction_(action, body) {
  switch (action) {
    case 'health':
      return { ok: true, status: 'ok', db: 'google_sheets', platform: 'Waged (GAS)', version: '4.0.0', timestamp: new Date().toISOString() };

    // Auth & Telegram Code-Link
    case 'auth_signup': return handleSignup_(body);
    case 'auth_login': return handleLogin_(body);
    case 'auth_logout': return handleLogout_(body);
    case 'auth_me': return handleMe_(body);
    case 'auth_update_profile': return handleUpdateProfile_(body);
    case 'auth_change_password': return handleChangePassword_(body);
    case 'auth_link_telegram_code': return handleLinkTelegramByCode_(body);
    case 'auth_unlink_telegram': return handleUnlinkTelegram_(body);
    case 'auth_test_telegram': return handleTestTelegram_(body);

    // Referrals
    case 'referral_validate': return handleReferralValidate_(body);
    case 'referral_me': return handleReferralMe_(body);

    // Subscriptions
    case 'plans_list': return { ok: true, plans: getPlansArray_(), paymentConfig: getPaymentConfig_(), trialDays: TRIAL_DAYS };
    case 'subscription_me': return handleSubscriptionMe_(body);
    case 'subscription_request': return handleSubscriptionRequest_(body);
    case 'subscription_downgrade': return handleSubscriptionDowngrade_(body);

    // Items & Platform-Only Print Studio
    case 'items_list': return handleItemsList_(body);
    case 'items_create': return handleItemsCreate_(body);
    case 'items_update': return handleItemsUpdate_(body);
    case 'items_delete': return handleItemsDelete_(body);
    case 'items_scans': return handleItemsScans_(body);
    case 'print_prepare': return handlePrintPrepare_(body);
    case 'print_commit': return handlePrintCommit_(body);

    // Public Scan
    case 'scan_info': return handleScanInfo_(body);
    case 'scan_record': return handleScanRecord_(body);

    // Chat
    case 'chat_messages': return handleChatMessages_(body);
    case 'chat_send': return handleChatSend_(body);
    case 'chat_conversations': return handleChatConversations_(body);
    case 'chat_delete': return handleChatDelete_(body);

    // Admin & Super Admin
    case 'admin_overview': return handleAdminOverview_(body);
    case 'admin_requests': return handleAdminRequests_(body);
    case 'admin_approve_request': return handleAdminApproveRequest_(body);
    case 'admin_reject_request': return handleAdminRejectRequest_(body);
    case 'admin_subscriptions': return handleAdminSubscriptions_(body);
    case 'admin_users': return handleAdminUsers_(body);
    case 'admin_get_user_detail': return handleAdminGetUserDetail_(body);
    case 'admin_update_user_controls': return handleAdminUpdateUserControls_(body);
    case 'admin_toggle_item': return handleAdminToggleItem_(body);
    case 'admin_extend_user': return handleAdminExtendUser_(body);
    case 'admin_expire_user': return handleAdminExpireUser_(body);
    case 'admin_set_user_plan': return handleAdminSetUserPlan_(body);
    case 'admin_list_admins': return handleAdminListAdmins_(body);
    case 'admin_add_admin': return handleAdminAddAdmin_(body);
    case 'admin_revoke_admin': return handleAdminRevokeAdmin_(body);
    case 'admin_referrals_list': return handleAdminReferralsList_(body);
    case 'admin_referral_create': return handleAdminReferralCreate_(body);
    case 'admin_referral_toggle': return handleAdminReferralToggle_(body);
    case 'admin_referral_redemptions': return handleAdminReferralRedemptions_(body);

    default:
      fail_('المسار غير معروف: ' + action, 404);
  }
}

// =============================================================================
// 4. SECURITY: HASHING, HMAC TOKENS, RATE LIMITING & AUDIT
// =============================================================================

function bytesToHex_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var v = (bytes[i] < 0) ? bytes[i] + 256 : bytes[i];
    out += ('0' + v.toString(16)).slice(-2);
  }
  return out;
}

function hashPassword_(password, salt) {
  var val = String(salt) + ':' + String(password);
  for (var i = 0; i < 600; i++) {
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, val, Utilities.Charset.UTF_8);
    val = bytesToHex_(digest);
  }
  return val;
}

function safeEquals_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function base64UrlEncode_(str) {
  return Utilities.base64EncodeWebSafe(str).replace(/=+$/, '');
}

function base64UrlDecode_(str) {
  var s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Utilities.newBlob(Utilities.base64Decode(s)).getDataAsString();
}

function createToken_(user) {
  var cfg = getConfig_();
  var payload = {
    id: Number(user.id),
    email: user.email,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60)
  };
  var payloadB64 = base64UrlEncode_(JSON.stringify(payload));
  var sigBytes = Utilities.computeHmacSha256Signature(payloadB64, cfg.HMAC_SECRET);
  return payloadB64 + '.' + bytesToHex_(sigBytes);
}

function verifyToken_(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') === -1) return null;
  var parts = token.split('.');
  if (parts.length !== 2) return null;
  var cfg = getConfig_();
  var expectedSig = bytesToHex_(Utilities.computeHmacSha256Signature(parts[0], cfg.HMAC_SECRET));
  if (!safeEquals_(parts[1], expectedSig)) return null;
  try {
    var payload = JSON.parse(base64UrlDecode_(parts[0]));
    if (!payload || !payload.id || !payload.exp) return null;
    if (Math.floor(Date.now() / 1000) > Number(payload.exp)) return null;
    var cache = CacheService.getScriptCache();
    if (cache.get('rev_' + parts[1].slice(0, 32))) return null;
    var props = getProps_();
    var pwdChangedSec = Number(props.getProperty('pwd_chg_' + payload.id) || '0');
    if (pwdChangedSec && Number(payload.iat || 0) < pwdChangedSec) return null;
    var logoutAtSec = Number(props.getProperty('logout_at_' + payload.id) || '0');
    if (logoutAtSec && Number(payload.iat || 0) < logoutAtSec) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

function handleLogout_(body) {
  var token = String(body.token || '');
  var payload = verifyToken_(token);
  if (payload && payload.id) {
    getProps_().setProperty('logout_at_' + payload.id, String(Math.floor(Date.now() / 1000) + 1));
  }
  if (token && token.indexOf('.') !== -1) {
    var sig = token.split('.')[1];
    if (sig) CacheService.getScriptCache().put('rev_' + sig.slice(0, 32), '1', 21600);
  }
  return { ok: true, message: 'تم تسجيل الخروج بنجاح' };
}

function requireAuth_(token, allowSuspended) {
  var payload = verifyToken_(token);
  if (!payload) fail_('انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً', 401);
  var user = findById_(SHEET_NAMES.USERS, payload.id);
  if (!user) fail_('المستخدم غير موجود', 401);
  if (!allowSuspended && user.role !== 'super_admin') {
    var ov = parseOverrides_(user.feature_overrides);
    if (String(user.account_status || 'active') === 'suspended' || ov.accountLocked === true) {
      fail_('تم إيقاف هذا الحساب مؤقتاً من قبل الإدارة. يرجى التواصل مع الدعم الفني.', 403, { featureLocked: 'account' });
    }
  }
  return user;
}

function requireAdmin_(token) {
  var user = requireAuth_(token, false);
  if (user.role !== 'admin' && user.role !== 'super_admin') {
    fail_('غير مصرح: هذه اللوحة مخصصة لمسؤولي تفعيل الحسابات فقط', 403);
  }
  return user;
}

function requireSuperAdmin_(token) {
  var user = requireAuth_(token, false);
  if (user.role !== 'super_admin') {
    fail_('غير مصرح: هذه الصلاحية محصورة في الحساب الرئيسي فقط', 403);
  }
  return user;
}

function checkRateLimit_(key, maxHits, windowSec) {
  var cache = CacheService.getScriptCache();
  var safeKey = 'rl_' + String(key).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 120);
  var cur = Number(cache.get(safeKey) || '0');
  if (cur >= maxHits) {
    fail_('تم تجاوز الحد المسموح من الطلبات، يرجى الانتظار قليلاً والمحاولة مجدداً.', 429);
  }
  cache.put(safeKey, String(cur + 1), windowSec);
}

function logAdminAudit_(adminId, targetUserId, action, details) {
  insertRow_(SHEET_NAMES.AUDIT_LOGS, {
    admin_user_id: Number(adminId || 0),
    target_user_id: Number(targetUserId || 0),
    action: String(action || '').slice(0, 80),
    details: String(details || '').slice(0, 500),
    created_at: new Date().toISOString()
  });
}

// =============================================================================
// 5. GOOGLE SHEETS CRUD HELPERS (HEADER-SAFE & FORMULA-INJECTION-SAFE)
// =============================================================================

function getSheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    var headers = SCHEMAS[name];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getSheetHeaders_(sheet, sheetName) {
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) return SCHEMAS[sheetName].slice();
  return sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
}

function readAll_(sheetName) {
  var sheet = getSheet_(sheetName);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var headers = getSheetHeaders_(sheet, sheetName);
  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var canonical = SCHEMAS[sheetName] || headers;
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var obj = { _row: i + 2 };
    for (var c = 0; c < canonical.length; c++) obj[canonical[c]] = '';
    for (var j = 0; j < headers.length; j++) {
      var val = values[i][j];
      if (val instanceof Date) val = val.toISOString();
      if (headers[j]) obj[headers[j]] = val;
    }
    rows.push(obj);
  }
  return rows;
}

function findById_(sheetName, id) {
  var target = Number(id);
  var rows = readAll_(sheetName);
  for (var i = 0; i < rows.length; i++) {
    if (Number(rows[i].id) === target) return rows[i];
  }
  return null;
}

function nextId_(sheetName) {
  var rows = readAll_(sheetName);
  var maxId = 0;
  for (var i = 0; i < rows.length; i++) {
    var id = Number(rows[i].id || 0);
    if (id > maxId) maxId = id;
  }
  return maxId + 1;
}

function sanitizeCell_(val) {
  if (val === undefined || val === null) return '';
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  var s = String(val);
  if (/^-?\d+(\.\d+)?$/.test(s.trim())) return s;
  if (/^[=+\-@\t\r]/.test(s)) return "'" + s;
  return s;
}

function ensureMissingColumns_(sheet, sheetName, dataKeys) {
  var headers = getSheetHeaders_(sheet, sheetName);
  var missing = dataKeys.filter(function (k) { return k !== '_row' && headers.indexOf(k) === -1 && (SCHEMAS[sheetName] || []).indexOf(k) !== -1; });
  if (missing.length > 0) {
    var startCol = headers.length + 1;
    sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
    sheet.getRange(1, startCol, 1, missing.length).setFontWeight('bold');
    headers = headers.concat(missing);
  }
  return headers;
}

function insertRow_(sheetName, data) {
  var sheet = getSheet_(sheetName);
  var headers = ensureMissingColumns_(sheet, sheetName, SCHEMAS[sheetName] || Object.keys(data));
  var id = data.id ? Number(data.id) : nextId_(sheetName);
  data.id = id;
  var rowVals = headers.map(function (h) { return sanitizeCell_(data[h]); });
  sheet.appendRow(rowVals);
  data._row = sheet.getLastRow();
  return data;
}

function updateRow_(sheetName, rowIndex, patch) {
  var sheet = getSheet_(sheetName);
  var headers = ensureMissingColumns_(sheet, sheetName, Object.keys(patch));
  var current = sheet.getRange(rowIndex, 1, 1, headers.length).getValues()[0];
  for (var j = 0; j < headers.length; j++) {
    var key = headers[j];
    if (patch.hasOwnProperty(key)) current[j] = sanitizeCell_(patch[key]);
  }
  sheet.getRange(rowIndex, 1, 1, headers.length).setValues([current]);
}

function isTruthy_(v) {
  return v === true || v === 1 || String(v).toLowerCase() === 'true' || String(v) === '1';
}

// =============================================================================
// 6. PLANS, TRIAL, ENTITLEMENTS & SOFT-DELETE HELPERS
// =============================================================================

function getPlansArray_() {
  return [PLANS.free, PLANS.pro, PLANS.business];
}

function getPlan_(planId) {
  return PLANS[planId] || PLANS.free;
}

function getPaymentConfig_() {
  var cfg = getConfig_();
  return {
    method: 'instapay',
    label: 'InstaPay (إنستا باي)',
    targetNumber: cfg.INSTAPAY_NUMBER,
    accountName: 'منصة واجد - Waged',
    slaHours: 24
  };
}

function parseOverrides_(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    var obj = JSON.parse(String(raw));
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
  } catch (e) {
    return {};
  }
}

function getEffectivePlan_(user) {
  if (!user || !user.plan_id || user.plan_id === 'free') return PLANS.free;
  var status = String(user.subscription_status || 'active');
  if (status !== 'active' && status !== 'trial') return PLANS.free;
  if (user.subscription_expires_at) {
    var expMs = new Date(user.subscription_expires_at).getTime();
    if (!isNaN(expMs) && expMs <= Date.now()) return PLANS.free;
  }
  return getPlan_(user.plan_id);
}

function getSubscriptionTiming_(user) {
  var planId = (user && user.plan_id) || 'free';
  var assignedPlan = getPlan_(planId);
  var status = String((user && user.subscription_status) || 'active');
  if (planId === 'free') {
    return {
      state: 'free',
      isPaid: false,
      isTrial: false,
      isExpired: false,
      isExpiringSoon: false,
      remainingMs: null,
      remainingDays: null,
      remainingHours: null,
      remainingLabel: 'باقة مجانية (الرموز موقوفة لحين الاشتراك)',
      assignedPlan: assignedPlan
    };
  }
  var now = Date.now();
  var expMs = user.subscription_expires_at ? new Date(user.subscription_expires_at).getTime() : null;
  var statusExpired = status === 'expired';
  var isTrialStatus = status === 'trial';

  if (statusExpired || (expMs !== null && !isNaN(expMs) && expMs <= now)) {
    var elapsedMs = expMs ? Math.max(0, now - expMs) : 0;
    var elapsedDays = Math.floor(elapsedMs / 86400000);
    var elapsedHours = Math.floor((elapsedMs % 86400000) / 3600000);
    var label = isTrialStatus ? 'انتهت الفترة التجريبية' : 'انتهى الاشتراك';
    if (expMs) {
      if (elapsedDays >= 1) label += ' منذ ' + elapsedDays + ' يوم';
      else if (elapsedHours >= 1) label += ' منذ ' + elapsedHours + ' ساعة';
      else label += ' للتو';
    }
    return {
      state: 'expired',
      isPaid: !isTrialStatus,
      isTrial: isTrialStatus,
      isExpired: true,
      isExpiringSoon: false,
      remainingMs: 0,
      remainingDays: 0,
      remainingHours: 0,
      remainingLabel: label,
      assignedPlan: assignedPlan
    };
  }

  if (expMs === null || isNaN(expMs)) {
    return {
      state: isTrialStatus ? 'trial' : 'active',
      isPaid: !isTrialStatus,
      isTrial: isTrialStatus,
      isExpired: false,
      isExpiringSoon: false,
      remainingMs: null,
      remainingDays: null,
      remainingHours: null,
      remainingLabel: isTrialStatus ? 'فترة تجريبية مفتوحة' : 'مفتوح المدة',
      assignedPlan: assignedPlan
    };
  }

  var remainingMs = expMs - now;
  var remainingDays = Math.floor(remainingMs / 86400000);
  var remainingHours = Math.floor((remainingMs % 86400000) / 3600000);
  var isExpiringSoon = remainingMs <= (3 * 86400000);
  var remLabel = '';
  if (remainingDays >= 1) {
    remLabel = remainingHours > 0
      ? 'متبقي ' + remainingDays + ' يوم و ' + remainingHours + ' ساعة'
      : 'متبقي ' + remainingDays + ' يوم';
  } else if (remainingHours >= 1) {
    remLabel = 'متبقي ' + remainingHours + ' ساعة';
  } else {
    remLabel = 'متبقي ' + Math.max(1, Math.floor(remainingMs / 60000)) + ' دقيقة';
  }
  if (isTrialStatus) remLabel = 'تجريبي — ' + remLabel;

  return {
    state: isExpiringSoon ? 'expiring_soon' : (isTrialStatus ? 'trial' : 'active'),
    isPaid: !isTrialStatus,
    isTrial: isTrialStatus,
    isExpired: false,
    isExpiringSoon: isExpiringSoon,
    remainingMs: remainingMs,
    remainingDays: remainingDays,
    remainingHours: remainingHours,
    remainingLabel: remLabel,
    assignedPlan: assignedPlan
  };
}

/**
 * Single authoritative Entitlements Resolver (Plan + Admin Overrides!).
 * Values in feature_overrides: true/false (force on/off), null/undefined (inherit from plan).
 */
function getUserEntitlements_(user) {
  var plan = getEffectivePlan_(user);
  var timing = getSubscriptionTiming_(user);
  var ov = parseOverrides_(user && user.feature_overrides);

  function resolveBool(key, planDefault) {
    if (ov[key] === true) return true;
    if (ov[key] === false) return false;
    return Boolean(planDefault);
  }

  var printsUsed = Math.max(0, Number((user && user.print_count) || 0));
  var extraPrints = Math.max(0, Number((user && user.extra_prints) || 0));
  var unlimitedPrints = resolveBool('unlimitedPrints', plan.capabilities.unlimitedPrints);
  var maxPrints = unlimitedPrints ? 999999 : (FREE_MAX_PRINTS + extraPrints);
  var forceQrPause = Boolean(ov.forceQrPause === true);
  var accountLocked = (String((user && user.account_status) || 'active') === 'suspended') || Boolean(ov.accountLocked === true);
  var maxActiveItems = (forceQrPause || accountLocked) ? 0 : Number(plan.maxItems || 0);
  var maxSavedItems = Math.max(Number(plan.maxSavedItems || FREE_MAX_SAVED_ITEMS), maxActiveItems);

  return {
    effectivePlanId: plan.id,
    planName: plan.name,
    isTrial: timing.isTrial && !timing.isExpired,
    isExpired: timing.isExpired,
    accountLocked: accountLocked,
    forceQrPause: forceQrPause,
    telegramAlerts: resolveBool('telegramAlerts', plan.capabilities.telegramAlerts),
    printStudioPro: resolveBool('printStudioPro', plan.capabilities.printStudioPro),
    lostMode: resolveBool('lostMode', plan.capabilities.lostMode),
    batchPrint: resolveBool('batchPrint', plan.capabilities.batchPrint),
    unlimitedPrints: unlimitedPrints,
    referralEnabled: resolveBool('referralEnabled', true),
    printsUsed: printsUsed,
    extraPrints: extraPrints,
    maxPrints: maxPrints,
    printsRemaining: unlimitedPrints ? 999999 : Math.max(0, maxPrints - printsUsed),
    maxActiveItems: maxActiveItems,
    maxSavedItems: maxSavedItems,
    overrides: ov
  };
}

function getItemLockState_(item, owner, ownerActiveItemsSorted) {
  if (isTruthy_(item.deleted)) return { operational: false, reason: 'deleted', message: 'رمز الـ QR غير صالح أو تم حذفه' };
  if (item.status === 'disabled') return { operational: false, reason: 'disabled', message: 'تم تعطيل هذا الرمز مؤقتاً بواسطة المالك' };
  if (!owner) return { operational: false, reason: 'missing_owner', message: 'رمز الـ QR غير صالح' };

  var ent = getUserEntitlements_(owner);
  if (ent.accountLocked) return { operational: false, reason: 'account_suspended', message: 'هذا الحساب موقوف مؤقتاً من قبل الإدارة' };
  if (ent.forceQrPause) return { operational: false, reason: 'admin_paused', message: 'تم إيقاف هذا الرمز مؤقتاً من قبل الإدارة' };
  if (ent.maxActiveItems <= 0) {
    return {
      operational: false,
      reason: 'subscription_required',
      message: 'تم إيقاف هذا الرمز مؤقتاً لانتهاء الفترة التجريبية أو الاشتراك. بمجرد تجديد المالك سيعود الرمز للعمل تلقائياً.'
    };
  }

  var list = ownerActiveItemsSorted || readAll_(SHEET_NAMES.ITEMS)
    .filter(function (i) { return Number(i.user_id) === Number(owner.id) && !isTruthy_(i.deleted); })
    .sort(function (a, b) { return Number(a.id) - Number(b.id); });

  var rank = 0;
  for (var i = 0; i < list.length; i++) {
    if (Number(list[i].id) === Number(item.id)) { rank = i; break; }
  }
  if (rank >= ent.maxActiveItems) {
    return {
      operational: false,
      reason: 'plan_limit',
      message: 'تم إيقاف هذا الرمز مؤقتاً لتجاوز حد باقة المالك الحالية. جدّد أو رقِّ الباقة لإعادة التفعيل.'
    };
  }
  return { operational: true, reason: 'active', message: '' };
}

function syncExpiredSubscriptions() {
  var users = readAll_(SHEET_NAMES.USERS);
  var now = Date.now();
  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    var status = String(u.subscription_status || 'active');
    if (u.plan_id !== 'free' && (status === 'active' || status === 'trial') && u.subscription_expires_at) {
      var expMs = new Date(u.subscription_expires_at).getTime();
      if (!isNaN(expMs) && expMs <= now) {
        updateRow_(SHEET_NAMES.USERS, u._row, { subscription_status: 'expired' });
        // Send final expiry notice only if user had Telegram linked
        if (u.telegram_chat_id) {
          var label = status === 'trial' ? 'انتهت فترتك التجريبية (15 يوم)' : 'انتهت مدة اشتراكك';
          sendTelegramMessage_(
            u.telegram_chat_id,
            '<b>' + label + ' في منصة واجد</b>\n\nتم إيقاف رموز QR الخاصة بك مؤقتاً مع الاحتفاظ بجميع بياناتك دون حذف. اشترك عبر إنستا باي لإعادة تشغيل نفس الملصقات فوراً.'
          );
        }
      }
    }
  }
}

// =============================================================================
// 7. REFERRAL SYSTEM (PERSONAL + CAMPAIGN CODES, ANTI-FRAUD, SERVER PRICING)
// =============================================================================

function generateUniqueReferralCode_() {
  var existing = {};
  readAll_(SHEET_NAMES.REFERRALS).forEach(function (r) { existing[normalizeCode_(r.code)] = true; });
  readAll_(SHEET_NAMES.USERS).forEach(function (u) { if (u.referral_code) existing[normalizeCode_(u.referral_code)] = true; });
  for (var i = 0; i < 20; i++) {
    var code = generateClearCode_('WGD-', 6);
    if (!existing[code]) return code;
  }
  return 'WGD-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase();
}

function ensureUserReferralRow_(user) {
  if (!user || !user.referral_code) return null;
  var norm = normalizeCode_(user.referral_code);
  var found = readAll_(SHEET_NAMES.REFERRALS).filter(function (r) { return normalizeCode_(r.code) === norm; })[0];
  if (found) return found;
  return insertRow_(SHEET_NAMES.REFERRALS, {
    code: norm,
    type: 'user',
    owner_user_id: Number(user.id),
    discount_percent: DEFAULT_USER_REFERRAL_DISCOUNT,
    referee_bonus_days: DEFAULT_REFEREE_BONUS_DAYS,
    referrer_bonus_days: DEFAULT_REFERRER_BONUS_DAYS,
    max_uses: 0,
    uses_count: 0,
    expires_at: '',
    active: true,
    notes: 'كود إحالة شخصي تلقائي',
    created_by: Number(user.id),
    created_at: new Date().toISOString()
  });
}

function findValidReferral_(rawCode, excludeUserId) {
  var code = normalizeCode_(rawCode);
  if (!code || code.length < 3) return null;
  var row = readAll_(SHEET_NAMES.REFERRALS).filter(function (r) { return normalizeCode_(r.code) === code; })[0];
  if (!row) return { valid: false, error: 'كود الإحالة أو الخصم غير موجود' };
  if (!isTruthy_(row.active)) return { valid: false, error: 'هذا الكود غير مفعّل حالياً' };
  if (row.expires_at) {
    var expMs = new Date(row.expires_at).getTime();
    if (!isNaN(expMs) && expMs <= Date.now()) return { valid: false, error: 'انتهت صلاحية هذا الكود' };
  }
  var maxUses = Number(row.max_uses || 0);
  var usesCount = Number(row.uses_count || 0);
  if (maxUses > 0 && usesCount >= maxUses) return { valid: false, error: 'وصل هذا الكود للحد الأقصى للاستخدام' };
  if (excludeUserId && Number(row.owner_user_id || 0) === Number(excludeUserId)) {
    return { valid: false, error: 'لا يمكنك استخدام كود الإحالة الخاص بك' };
  }
  return { valid: true, referral: row };
}

function handleReferralValidate_(body) {
  var code = normalizeCode_(body.code);
  checkRateLimit_('ref_val_' + code.slice(0, 12), 25, 300);
  if (!code) fail_('يرجى إدخال كود الإحالة أو الخصم');
  var uid = null;
  if (body.token) {
    var p = verifyToken_(body.token);
    if (p) uid = p.id;
  }
  var check = findValidReferral_(code, uid);
  if (!check || !check.valid) fail_((check && check.error) || 'الكود غير صالح', 404);
  var r = check.referral;
  return {
    ok: true,
    code: r.code,
    type: r.type,
    discountPercent: Math.max(0, Math.min(80, Number(r.discount_percent || 0))),
    refereeBonusDays: Math.max(0, Number(r.referee_bonus_days || 0)),
    referrerBonusDays: Math.max(0, Number(r.referrer_bonus_days || 0))
  };
}

function handleReferralMe_(body) {
  var user = requireAuth_(body.token);
  var ent = getUserEntitlements_(user);
  if (!user.referral_code) {
    var newCode = generateUniqueReferralCode_();
    updateRow_(SHEET_NAMES.USERS, user._row, { referral_code: newCode });
    user.referral_code = newCode;
  }
  var refRow = ensureUserReferralRow_(user);
  var cfg = getConfig_();
  var redemptions = readAll_(SHEET_NAMES.REFERRAL_REDEMPTIONS).filter(function (x) {
    return Number(x.referrer_user_id) === Number(user.id);
  });
  var users = readAll_(SHEET_NAMES.USERS);
  var userMap = {};
  users.forEach(function (u) { userMap[Number(u.id)] = u; });

  var rewardedCount = 0;
  var pendingCount = 0;
  var totalBonusDaysEarned = 0;
  var history = redemptions.sort(function (a, b) { return Number(b.id) - Number(a.id); }).map(function (x) {
    if (x.status === 'rewarded') {
      rewardedCount++;
      totalBonusDaysEarned += Number(x.referrer_bonus_days || 0);
    } else if (x.status === 'pending_conversion') {
      pendingCount++;
    }
    var refUser = userMap[Number(x.referred_user_id)];
    return {
      id: Number(x.id),
      referredName: refUser ? refUser.name : 'مستخدم',
      status: x.status,
      bonusDays: Number(x.referrer_bonus_days || 0),
      created_at: x.created_at,
      rewarded_at: x.rewarded_at || null
    };
  });

  // Also check user's own unused referred discount
  var ownPendingDiscount = null;
  if (user.referred_by_code) {
    var myRed = readAll_(SHEET_NAMES.REFERRAL_REDEMPTIONS).filter(function (x) {
      return Number(x.referred_user_id) === Number(user.id) && x.status === 'pending_conversion';
    })[0];
    if (myRed) {
      ownPendingDiscount = {
        code: myRed.referral_code,
        discountPercent: Number(myRed.discount_percent || 0),
        bonusDays: Number(myRed.referee_bonus_days || 0)
      };
    }
  }

  return {
    ok: true,
    enabled: ent.referralEnabled,
    referralCode: user.referral_code,
    shareLink: cfg.APP_URL + '/login.html?tab=signup&ref=' + encodeURIComponent(user.referral_code),
    discountPercent: refRow ? Number(refRow.discount_percent || DEFAULT_USER_REFERRAL_DISCOUNT) : DEFAULT_USER_REFERRAL_DISCOUNT,
    refereeBonusDays: refRow ? Number(refRow.referee_bonus_days || DEFAULT_REFEREE_BONUS_DAYS) : DEFAULT_REFEREE_BONUS_DAYS,
    referrerBonusDays: refRow ? Number(refRow.referrer_bonus_days || DEFAULT_REFERRER_BONUS_DAYS) : DEFAULT_REFERRER_BONUS_DAYS,
    stats: {
      totalSignups: redemptions.length,
      pendingCount: pendingCount,
      rewardedCount: rewardedCount,
      totalBonusDaysEarned: totalBonusDaysEarned
    },
    ownPendingDiscount: ownPendingDiscount,
    history: history
  };
}

// =============================================================================
// 8. AUTH HANDLERS (15-DAY BUSINESS TRIAL + REFERRAL ON SIGNUP)
// =============================================================================

function handleSignup_(body) {
  var name = String(body.name || '').trim();
  var email = String(body.email || '').toLowerCase().trim();
  var password = String(body.password || '');
  var phone = String(body.phone || '').trim();
  var refCodeInput = normalizeCode_(body.referralCode || '');

  if (name.length < 2 || name.length > 80) fail_('الاسم يجب أن يكون بين حرفين و80 حرفاً');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail_('صيغة البريد الإلكتروني غير صحيحة');
  if (password.length < 6) fail_('كلمة المرور يجب أن لا تقل عن 6 أحرف');

  checkRateLimit_('signup_' + email, 8, 600);

  var users = readAll_(SHEET_NAMES.USERS);
  if (users.some(function (u) { return String(u.email).toLowerCase() === email; })) {
    fail_('البريد الإلكتروني مسجل بالفعل');
  }

  // Validate optional referral code BEFORE creating account
  var validRef = null;
  if (refCodeInput) {
    var check = findValidReferral_(refCodeInput, null);
    if (!check || !check.valid) fail_((check && check.error) || 'كود الإحالة غير صالح');
    validRef = check.referral;
    // Basic anti-fraud: block duplicate phone matching referrer
    if (phone && validRef.owner_user_id) {
      var ownerRow = findById_(SHEET_NAMES.USERS, validRef.owner_user_id);
      if (ownerRow && ownerRow.phone && String(ownerRow.phone).trim() === phone) {
        fail_('لا يمكن استخدام كود إحالة مرتبط بنفس رقم الهاتف');
      }
    }
  }

  var bonusTrialDays = validRef ? Math.max(0, Number(validRef.referee_bonus_days || 0)) : 0;
  var trialTotalDays = TRIAL_DAYS + bonusTrialDays;
  var expiresAt = new Date(Date.now() + trialTotalDays * 86400000).toISOString();
  var personalCode = generateUniqueReferralCode_();
  var salt = Utilities.getUuid().replace(/-/g, '');
  var nowIso = new Date().toISOString();

  var newUser = insertRow_(SHEET_NAMES.USERS, {
    name: name,
    email: email,
    password_hash: hashPassword_(password, salt),
    salt: salt,
    phone: phone,
    role: 'user',
    plan_id: 'business',           // 15-day automatic trial on highest plan!
    subscription_status: 'trial',
    subscription_expires_at: expiresAt,
    telegram_chat_id: '',
    telegram_link_token: Utilities.getUuid().replace(/-/g, ''),
    created_at: nowIso,
    trial_used: 1,
    print_count: 0,
    extra_prints: 0,
    referral_code: personalCode,
    referred_by_code: validRef ? validRef.code : '',
    account_status: 'active',
    feature_overrides: '{}'
  });

  ensureUserReferralRow_(newUser);

  if (validRef) {
    insertRow_(SHEET_NAMES.REFERRAL_REDEMPTIONS, {
      referral_code: validRef.code,
      referrer_user_id: Number(validRef.owner_user_id || 0),
      referred_user_id: Number(newUser.id),
      status: 'pending_conversion', // Referrer only rewarded after real paid InstaPay approval!
      discount_percent: Math.max(0, Math.min(80, Number(validRef.discount_percent || 0))),
      referee_bonus_days: bonusTrialDays,
      referrer_bonus_days: Math.max(0, Number(validRef.referrer_bonus_days || 0)),
      rewarded_at: '',
      created_at: nowIso
    });
    updateRow_(SHEET_NAMES.REFERRALS, validRef._row, {
      uses_count: Number(validRef.uses_count || 0) + 1
    });
  }

  var token = createToken_(newUser);
  var msg = 'تم إنشاء حسابك بنجاح وتفعيل الفترة التجريبية المجانية (' + trialTotalDays + ' يوماً على باقة الأعمال)!';
  return {
    ok: true,
    message: msg,
    user: { id: newUser.id, name: newUser.name, email: newUser.email, role: 'user', plan_id: 'business', trialDays: trialTotalDays },
    token: token
  };
}

function handleLogin_(body) {
  var email = String(body.email || '').toLowerCase().trim();
  var password = String(body.password || '');
  if (!email || !password) fail_('يرجى إدخال البريد الإلكتروني وكلمة المرور');
  checkRateLimit_('login_' + email, 20, 600);

  var users = readAll_(SHEET_NAMES.USERS);
  var user = users.filter(function (u) { return String(u.email).toLowerCase() === email; })[0];
  if (!user) fail_('بيانات الدخول غير صحيحة', 401);
  if (!safeEquals_(hashPassword_(password, user.salt), user.password_hash)) fail_('بيانات الدخول غير صحيحة', 401);

  var ov = parseOverrides_(user.feature_overrides);
  if (user.role !== 'super_admin' && (String(user.account_status || 'active') === 'suspended' || ov.accountLocked === true)) {
    fail_('تم إيقاف هذا الحساب مؤقتاً من قبل الإدارة. يرجى التواصل مع الدعم الفني.', 403);
  }

  var token = createToken_(user);
  var plan = getEffectivePlan_(user);
  return {
    ok: true,
    message: 'تم تسجيل الدخول بنجاح',
    user: { id: Number(user.id), name: user.name, email: user.email, role: user.role || 'user', plan_id: plan.id },
    token: token
  };
}

function handleMe_(body) {
  var user = requireAuth_(body.token, true);
  var cfg = getConfig_();
  var ent = getUserEntitlements_(user);
  var botConfigured = Boolean(cfg.TELEGRAM_BOT_TOKEN && cfg.TELEGRAM_BOT_USERNAME);
  var botUrl = botConfigured ? ('https://t.me/' + cfg.TELEGRAM_BOT_USERNAME) : null;

  return {
    ok: true,
    user: {
      id: Number(user.id),
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      role: user.role || 'user',
      account_status: String(user.account_status || 'active'),
      telegram_chat_id: user.telegram_chat_id || '',
      plan_id: user.plan_id || 'free',
      subscription_status: user.subscription_status || 'active',
      subscription_expires_at: user.subscription_expires_at || null,
      referral_code: user.referral_code || '',
      referred_by_code: user.referred_by_code || '',
      plan: getEffectivePlan_(user),
      timing: getSubscriptionTiming_(user),
      entitlements: ent,
      botConfigured: botConfigured,
      telegramBotUsername: cfg.TELEGRAM_BOT_USERNAME || null,
      telegramBotUrl: botUrl
    }
  };
}

function handleUpdateProfile_(body) {
  var user = requireAuth_(body.token);
  var name = String(body.name || '').trim();
  if (name.length < 2) fail_('يرجى إدخال اسم صحيح لا يقل عن حرفين');
  updateRow_(SHEET_NAMES.USERS, user._row, { name: name, phone: String(body.phone || '').trim() });
  return { ok: true, message: 'تم تحديث بيانات الحساب بنجاح' };
}

function handleChangePassword_(body) {
  var user = requireAuth_(body.token);
  var cur = String(body.currentPassword || '');
  var next = String(body.newPassword || '');
  if (next.length < 6) fail_('كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف');
  if (!safeEquals_(hashPassword_(cur, user.salt), user.password_hash)) fail_('كلمة المرور الحالية غير صحيحة', 401);
  var newSalt = Utilities.getUuid().replace(/-/g, '');
  updateRow_(SHEET_NAMES.USERS, user._row, { salt: newSalt, password_hash: hashPassword_(next, newSalt) });
  getProps_().setProperty('pwd_chg_' + user.id, String(Math.floor(Date.now() / 1000) + 1));
  return { ok: true, message: 'تم تغيير كلمة المرور بنجاح' };
}

/**
 * SECURE Telegram BotFather linking by single-use 10-min code generated from /start!
 * Replaces old insecure raw chatId input entirely.
 */
function handleLinkTelegramByCode_(body) {
  var user = requireAuth_(body.token);
  var ent = getUserEntitlements_(user);
  if (!ent.telegramAlerts) {
    fail_('ميزة بوت تليجرام متاحة في الباقة الاحترافية وباقة الأعمال فقط. قم بالترقية لتفعيل الإشعارات الفورية.', 403, { upgradeRequired: true, featureLocked: 'telegramAlerts' });
  }
  checkRateLimit_('tg_code_' + user.id, 12, 600);

  var code = normalizeCode_(body.code);
  if (!/^WGD-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
    fail_('صيغة الكود غير صحيحة. أرسل /start للبوت للحصول على كود بالشكل WGD-XXXX-XXXX');
  }

  var row = readAll_(SHEET_NAMES.TG_CODES).filter(function (c) { return normalizeCode_(c.code) === code; })[0];
  if (!row) fail_('الكود غير صحيح أو غير موجود. اضغط Start في البوت للحصول على كود جديد.');
  if (isTruthy_(row.used)) fail_('تم استخدام هذا الكود مسبقاً. اضغط Start في البوت للحصول على كود جديد.');
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    fail_('انتهت صلاحية الكود (10 دقائق). أرسل /start للبوت للحصول على كود جديد.');
  }

  var chatId = String(row.telegram_chat_id);
  var taken = readAll_(SHEET_NAMES.USERS).some(function (u) {
    return Number(u.id) !== Number(user.id) && String(u.telegram_chat_id) === chatId;
  });
  if (taken) fail_('حساب تليجرام هذا مرتبط بالفعل بحساب آخر على المنصة.');

  updateRow_(SHEET_NAMES.TG_CODES, row._row, { used: true, used_by_user_id: Number(user.id) });
  updateRow_(SHEET_NAMES.USERS, user._row, { telegram_chat_id: chatId });

  sendTelegramMessage_(chatId, '<b>تم ربط حسابك في منصة واجد بنجاح!</b>\nأهلاً بك يا <b>' + escapeHtml_(user.name) + '</b>، ستصلك جميع تنبيهات المسح والرسائل هنا فوراً.');
  return { ok: true, message: 'تم ربط بوت تليجرام بحسابك بنجاح!', telegram_chat_id: chatId };
}

function handleUnlinkTelegram_(body) {
  var user = requireAuth_(body.token);
  updateRow_(SHEET_NAMES.USERS, user._row, { telegram_chat_id: '' });
  return { ok: true, message: 'تم إلغاء ربط تليجرام بنجاح' };
}

function handleTestTelegram_(body) {
  var user = requireAuth_(body.token);
  var ent = getUserEntitlements_(user);
  if (!ent.telegramAlerts) {
    fail_('ميزة بوت تليجرام مقفولة في باقتك الحالية.', 403, { upgradeRequired: true, featureLocked: 'telegramAlerts' });
  }
  if (!user.telegram_chat_id) fail_('حساب تليجرام غير مربوط بعد');
  var res = sendTelegramMessage_(user.telegram_chat_id, '<b>اختبار اتصال ناجح من منصة واجد</b>\nمرحباً ' + escapeHtml_(user.name) + '، التنبيهات تعمل بنجاح.');
  if (res && res.ok) return { ok: true, message: 'تم إرسال رسالة الاختبار إلى تليجرام بنجاح!' };
  if (res && res.simulated) return { ok: true, simulated: true, message: 'تم التحقق من الربط. (أضف TELEGRAM_BOT_TOKEN في Script Properties لإرسال رسائل حقيقية)' };
  fail_('تعذر إرسال الرسالة، تأكد من عدم حظر البوت في تليجرام');
}

// =============================================================================
// 9. SUBSCRIPTION HANDLERS (INSTAPAY + SERVER-SIDE REFERRAL DISCOUNT)
// =============================================================================

function handleSubscriptionMe_(body) {
  var user = requireAuth_(body.token, true);
  var plan = getEffectivePlan_(user);
  var ent = getUserEntitlements_(user);
  var timing = getSubscriptionTiming_(user);
  var itemsCount = readAll_(SHEET_NAMES.ITEMS).filter(function (i) {
    return Number(i.user_id) === Number(user.id) && !isTruthy_(i.deleted);
  }).length;

  var requests = readAll_(SHEET_NAMES.REQUESTS)
    .filter(function (r) { return Number(r.user_id) === Number(user.id); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, 10);

  var invoices = readAll_(SHEET_NAMES.LOGS)
    .filter(function (l) { return Number(l.user_id) === Number(user.id); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, 20);

  var pendingRequest = requests.filter(function (r) { return r.status === 'pending'; })[0] || null;

  var pendingDiscount = null;
  if (user.referred_by_code) {
    var red = readAll_(SHEET_NAMES.REFERRAL_REDEMPTIONS).filter(function (x) {
      return Number(x.referred_user_id) === Number(user.id) && x.status === 'pending_conversion';
    })[0];
    if (red) {
      pendingDiscount = {
        code: red.referral_code,
        discountPercent: Number(red.discount_percent || 0),
        bonusDays: Number(red.referee_bonus_days || 0)
      };
    }
  }

  return {
    ok: true,
    currentPlan: plan,
    assignedPlanId: user.plan_id || 'free',
    subscriptionStatus: user.subscription_status || 'active',
    expiresAt: user.subscription_expires_at || null,
    timing: timing,
    entitlements: ent,
    usage: {
      itemsCount: itemsCount,
      maxItems: ent.maxActiveItems,
      printsUsed: ent.printsUsed,
      maxPrints: ent.maxPrints,
      printsRemaining: ent.printsRemaining
    },
    pendingDiscount: pendingDiscount,
    paymentConfig: getPaymentConfig_(),
    pendingRequest: pendingRequest,
    requests: requests,
    invoices: invoices
  };
}

function handleSubscriptionRequest_(body) {
  var user = requireAuth_(body.token);
  var planId = String(body.planId || '');
  var cycle = String(body.billingCycle || 'monthly');
  var senderAccount = String(body.senderAccount || '').trim();
  var refNote = String(body.referenceNote || '').trim().slice(0, 300);
  var suppliedRefCode = normalizeCode_(body.referralCode || '');

  var targetPlan = PLANS[planId];
  if (!targetPlan || targetPlan.id === 'free') fail_('يرجى اختيار باقة مدفوعة صالحة');
  if (cycle !== 'monthly' && cycle !== 'yearly') fail_('دورة الدفع غير صالحة');
  if (senderAccount.length < 4) fail_('يرجى إدخال رقم الهاتف أو حساب إنستا باي المحول منه');

  var existingPending = readAll_(SHEET_NAMES.REQUESTS).some(function (r) {
    return Number(r.user_id) === Number(user.id) && r.status === 'pending';
  });
  if (existingPending) fail_('لديك طلب تفعيل قيد المراجعة بالفعل. سيتم التأكد خلال 24 ساعة.');

  var cfg = getConfig_();
  var originalAmount = cycle === 'yearly' ? targetPlan.priceYearly : targetPlan.priceMonthly;
  var discountPercent = 0;
  var appliedRefCode = '';

  // Server-side referral discount calculation (never trust client price!)
  var pendingRed = readAll_(SHEET_NAMES.REFERRAL_REDEMPTIONS).filter(function (x) {
    return Number(x.referred_user_id) === Number(user.id) && x.status === 'pending_conversion';
  })[0];

  if (pendingRed) {
    appliedRefCode = pendingRed.referral_code;
    discountPercent = Math.max(0, Math.min(80, Number(pendingRed.discount_percent || 0)));
  } else if (suppliedRefCode && !user.referred_by_code) {
    var check = findValidReferral_(suppliedRefCode, user.id);
    if (check && check.valid) {
      var refRow = check.referral;
      appliedRefCode = refRow.code;
      discountPercent = Math.max(0, Math.min(80, Number(refRow.discount_percent || 0)));
      insertRow_(SHEET_NAMES.REFERRAL_REDEMPTIONS, {
        referral_code: refRow.code,
        referrer_user_id: Number(refRow.owner_user_id || 0),
        referred_user_id: Number(user.id),
        status: 'pending_conversion',
        discount_percent: discountPercent,
        referee_bonus_days: Math.max(0, Number(refRow.referee_bonus_days || 0)),
        referrer_bonus_days: Math.max(0, Number(refRow.referrer_bonus_days || 0)),
        rewarded_at: '',
        created_at: new Date().toISOString()
      });
      updateRow_(SHEET_NAMES.REFERRALS, refRow._row, { uses_count: Number(refRow.uses_count || 0) + 1 });
      updateRow_(SHEET_NAMES.USERS, user._row, { referred_by_code: refRow.code });
    } else if (check && !check.valid) {
      fail_(check.error);
    }
  }

  var finalAmount = Math.round(originalAmount * (1 - discountPercent / 100));
  var nowIso = new Date().toISOString();

  var reqRow = insertRow_(SHEET_NAMES.REQUESTS, {
    user_id: Number(user.id),
    plan_id: targetPlan.id,
    billing_cycle: cycle,
    amount: finalAmount,
    original_amount: originalAmount,
    discount_percent: discountPercent,
    referral_code: appliedRefCode,
    currency: 'EGP',
    payment_method: 'instapay',
    target_number: cfg.INSTAPAY_NUMBER,
    sender_account: senderAccount.slice(0, 100),
    reference_note: refNote,
    status: 'pending',
    admin_note: '',
    reviewed_by: '',
    reviewed_at: '',
    created_at: nowIso
  });

  insertRow_(SHEET_NAMES.LOGS, {
    user_id: Number(user.id),
    plan_id: targetPlan.id,
    amount: finalAmount,
    currency: 'EGP',
    billing_cycle: cycle,
    status: 'pending',
    reference_code: 'INS-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
    created_at: nowIso
  });

  notifyAdminsPayment_(user.name, targetPlan.name, finalAmount, senderAccount, appliedRefCode, discountPercent);

  var msg = 'تم إرسال إشعار التحويل بمبلغ ' + finalAmount + ' ج.م على الرقم ' + cfg.INSTAPAY_NUMBER + ' بنجاح.';
  if (discountPercent > 0) msg += ' (تم تطبيق خصم كود ' + appliedRefCode + ' بنسبة ' + discountPercent + '%)';
  msg += ' سيتم التأكد وتفعيل باقتك خلال 24 ساعة.';
  return { ok: true, message: msg, request: reqRow };
}

function handleSubscriptionDowngrade_(body) {
  var user = requireAuth_(body.token);
  updateRow_(SHEET_NAMES.USERS, user._row, { plan_id: 'free', subscription_status: 'active', subscription_expires_at: '' });
  return { ok: true, message: 'تم التحويل إلى الباقة المجانية بنجاح. تبقى جميع رموزك محفوظة ويمكنك إعادة تفعيلها عند الاشتراك.' };
}

// =============================================================================
// 10. ITEMS (SOFT DELETE) & PLATFORM-ONLY PRINTING
// =============================================================================

function handleItemsList_(body) {
  var user = requireAuth_(body.token, true);
  var ent = getUserEntitlements_(user);
  var cfg = getConfig_();

  var allItems = readAll_(SHEET_NAMES.ITEMS)
    .filter(function (i) { return Number(i.user_id) === Number(user.id) && !isTruthy_(i.deleted); })
    .sort(function (a, b) { return Number(a.id) - Number(b.id); });

  var scans = readAll_(SHEET_NAMES.SCANS);
  var chats = readAll_(SHEET_NAMES.CHATS);

  var enriched = allItems.map(function (item) {
    var lock = getItemLockState_(item, user, allItems);
    var scanCount = scans.filter(function (s) { return Number(s.item_id) === Number(item.id); }).length;
    var chatCount = chats.filter(function (c) { return Number(c.item_id) === Number(item.id); }).length;
    return {
      id: Number(item.id),
      public_code: item.public_code,
      name: item.name,
      category: item.category || 'car',
      custom_message: item.custom_message || '',
      status: item.status || 'active',
      require_location: Number(item.require_location) !== 0 ? 1 : 0,
      scan_count: scanCount,
      chat_count: chatCount,
      operational: lock.operational,
      lockedByExpiration: !lock.operational && (lock.reason === 'subscription_required' || lock.reason === 'plan_limit' || lock.reason === 'admin_paused' || lock.reason === 'account_suspended'),
      lockReason: lock.reason,
      lockMessage: lock.message,
      scanUrl: cfg.APP_URL + '/scan.html?code=' + encodeURIComponent(item.public_code),
      created_at: item.created_at
    };
  });

  return { ok: true, items: enriched.reverse(), entitlements: ent };
}

function handleItemsCreate_(body) {
  var user = requireAuth_(body.token);
  var name = String(body.name || '').trim();
  if (!name) fail_('يرجى إدخال اسم الغرض');

  var ent = getUserEntitlements_(user);
  if (ent.maxActiveItems <= 0) {
    fail_('لإنشاء أو تفعيل رموز QR جديدة، يرجى الاشتراك في الباقة الاحترافية أو الأعمال. جميع رموزك السابقة محفوظة بأمان.', 403, { upgradeRequired: true, featureLocked: 'createItem' });
  }
  var currentCount = readAll_(SHEET_NAMES.ITEMS).filter(function (i) {
    return Number(i.user_id) === Number(user.id) && !isTruthy_(i.deleted);
  }).length;
  if (currentCount >= ent.maxActiveItems) {
    fail_('لقد وصلت للحد الأقصى لباقتك الحالية (' + ent.maxActiveItems + ' رموز QR). قم بالترقية لإضافة المزيد.', 403, { upgradeRequired: true });
  }

  var publicCode = 'wgd_' + Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  var cfg = getConfig_();
  var item = insertRow_(SHEET_NAMES.ITEMS, {
    user_id: Number(user.id),
    public_code: publicCode,
    name: name.slice(0, 100),
    category: sanitizeCategory_(body.category),
    custom_message: String(body.custom_message || 'في حالة الركنة أو العثور على هذا الغرض، يرجى مراسلتي هنا بأمان وبسرية تامة.').trim().slice(0, 500),
    status: 'active',
    require_location: body.require_location === false || body.require_location === 0 ? 0 : 1,
    created_at: new Date().toISOString(),
    deleted: false,
    deleted_at: ''
  });

  return {
    ok: true,
    message: 'تم إنشاء رمز الـ QR بنجاح',
    item: {
      id: Number(item.id),
      public_code: publicCode,
      name: item.name,
      category: item.category,
      status: 'active',
      scanUrl: cfg.APP_URL + '/scan.html?code=' + encodeURIComponent(publicCode)
    }
  };
}

function handleItemsUpdate_(body) {
  var user = requireAuth_(body.token);
  var item = findById_(SHEET_NAMES.ITEMS, body.id);
  if (!item || Number(item.user_id) !== Number(user.id) || isTruthy_(item.deleted)) fail_('الغرض غير موجود', 404);

  var ent = getUserEntitlements_(user);
  var status = body.status || item.status;
  if (['active', 'lost', 'disabled'].indexOf(status) === -1) fail_('حالة الغرض غير صالحة');
  if (status === 'lost' && !ent.lostMode) {
    fail_('وضع الطوارئ والمفقودات العاجل متاح في الباقات المدفوعة فقط.', 403, { upgradeRequired: true, featureLocked: 'lostMode' });
  }

  updateRow_(SHEET_NAMES.ITEMS, item._row, {
    name: body.name ? String(body.name).trim().slice(0, 100) : item.name,
    category: body.category !== undefined ? sanitizeCategory_(body.category) : item.category,
    custom_message: body.custom_message !== undefined ? String(body.custom_message).trim().slice(0, 500) : item.custom_message,
    status: status,
    require_location: body.require_location !== undefined ? (body.require_location ? 1 : 0) : item.require_location
  });
  return { ok: true, message: 'تم تحديث البيانات بنجاح' };
}

/**
 * SOFT DELETE: marks deleted = true & deleted_at without physically removing rows!
 * Scans, Chats, and Messages stay archived safely in the database.
 */
function handleItemsDelete_(body) {
  var user = requireAuth_(body.token);
  var item = findById_(SHEET_NAMES.ITEMS, body.id);
  if (!item || Number(item.user_id) !== Number(user.id) || isTruthy_(item.deleted)) fail_('الغرض غير موجود', 404);

  updateRow_(SHEET_NAMES.ITEMS, item._row, {
    deleted: true,
    deleted_at: new Date().toISOString(),
    status: 'disabled'
  });
  return { ok: true, message: 'تم حذف رمز الـ QR وإيقافه بنجاح' };
}

function handleItemsScans_(body) {
  var user = requireAuth_(body.token);
  var item = findById_(SHEET_NAMES.ITEMS, body.id);
  if (!item || Number(item.user_id) !== Number(user.id) || isTruthy_(item.deleted)) fail_('الغرض غير موجود', 404);
  var plan = getEffectivePlan_(user);

  var scans = readAll_(SHEET_NAMES.SCANS)
    .filter(function (s) { return Number(s.item_id) === Number(item.id); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, plan.maxScansView);

  return { ok: true, item: item, scans: scans };
}

function handlePrintPrepare_(body) {
  var user = requireAuth_(body.token);
  var code = String(body.code || '').trim();
  var item = findItemByCode_(code);
  if (!item || Number(item.user_id) !== Number(user.id) || isTruthy_(item.deleted)) {
    fail_('غير مصرح بطباعة هذا الرمز — الطباعة متاحة لمالك الرمز فقط من داخل المنصة.', 403);
  }
  var ent = getUserEntitlements_(user);
  var cfg = getConfig_();
  return {
    ok: true,
    item: {
      id: Number(item.id),
      public_code: item.public_code,
      name: item.name,
      category: item.category,
      scanUrl: cfg.APP_URL + '/scan.html?code=' + encodeURIComponent(item.public_code)
    },
    entitlements: ent
  };
}

function handlePrintCommit_(body) {
  var user = requireAuth_(body.token);
  var code = String(body.code || '').trim();
  var item = findItemByCode_(code);
  if (!item || Number(item.user_id) !== Number(user.id) || isTruthy_(item.deleted)) {
    fail_('غير مصرح بطباعة هذا الرمز.', 403);
  }

  var ent = getUserEntitlements_(user);
  if (!ent.unlimitedPrints && ent.printsUsed >= ent.maxPrints) {
    fail_('لقد استنفدت حد الطباعة للخطة المجانية (' + ent.maxPrints + ' طبعات). قم بالترقية إلى Pro أو Business للطباعة غير المحدودة.', 403, { upgradeRequired: true, featureLocked: 'printQuota' });
  }

  var stickerType = String(body.stickerType || 'car');
  var stickerTheme = String(body.stickerTheme || 'blue');
  var sheetCount = Number(body.sheetCount || 1);
  if (!ent.printStudioPro) {
    if (stickerTheme !== 'blue') {
      fail_('الألوان والقوالب المتقدمة متاحة في الباقات المدفوعة فقط.', 403, { upgradeRequired: true, featureLocked: 'printStudioPro' });
    }
    if (sheetCount > 1) {
      fail_('الطباعة المجمّعة متاحة في الباقات المدفوعة فقط. في الباقة المجانية يمكنك طباعة ملصق واحد بالصفحة.', 403, { upgradeRequired: true, featureLocked: 'printStudioPro' });
    }
  }
  if (sheetCount === 6 && !ent.batchPrint) {
    fail_('طباعة 6 ملصقات بالصفحة متاحة في باقة الأعمال فقط.', 403, { upgradeRequired: true, featureLocked: 'batchPrint' });
  }

  var newCount = ent.printsUsed + 1;
  updateRow_(SHEET_NAMES.USERS, user._row, { print_count: newCount });
  insertRow_(SHEET_NAMES.PRINT_LOGS, {
    user_id: Number(user.id),
    item_id: Number(item.id),
    sticker_type: stickerType.slice(0, 30),
    sticker_theme: stickerTheme.slice(0, 30),
    sheet_count: sheetCount,
    created_at: new Date().toISOString()
  });

  var remaining = ent.unlimitedPrints ? 999999 : Math.max(0, ent.maxPrints - newCount);
  return {
    ok: true,
    authorized: true,
    printsUsed: newCount,
    maxPrints: ent.maxPrints,
    printsRemaining: remaining,
    unlimitedPrints: ent.unlimitedPrints
  };
}

// =============================================================================
// 11. PUBLIC SCAN (ZERO-PII + ENFORCES EXPIRATION / SOFT DELETE / ADMIN PAUSE)
// =============================================================================

function findItemByCode_(code) {
  var clean = String(code || '').trim();
  if (!/^wgd_[a-zA-Z0-9]+$/.test(clean)) return null;
  var items = readAll_(SHEET_NAMES.ITEMS);
  for (var i = 0; i < items.length; i++) {
    if (String(items[i].public_code) === clean) return items[i];
  }
  return null;
}

function handleScanInfo_(body) {
  var code = String(body.code || '').trim();
  checkRateLimit_('scan_info_' + code, 40, 60);

  var cache = CacheService.getScriptCache();
  if (cache.get('miss_' + code)) fail_('رمز الـ QR غير صالح أو تم حذفه', 404);

  var item = findItemByCode_(code);
  if (!item || isTruthy_(item.deleted)) {
    cache.put('miss_' + code, '1', 120);
    fail_('رمز الـ QR غير صالح أو تم حذفه', 404);
  }
  var owner = findById_(SHEET_NAMES.USERS, item.user_id);
  var lock = getItemLockState_(item, owner, null);
  if (!lock.operational) fail_(lock.message, 403, { featureLocked: lock.reason });

  // Strictly Zero-PII
  return {
    ok: true,
    name: item.name,
    category: item.category,
    custom_message: item.custom_message || '',
    require_location: Number(item.require_location) !== 0,
    status: item.status
  };
}

function handleScanRecord_(body) {
  var code = String(body.code || '').trim();
  var sessionId = String(body.sessionId || ('sess_' + Utilities.getUuid().slice(0, 12)));
  checkRateLimit_('scan_rec_' + sessionId, 20, 60);
  checkRateLimit_('scan_code_' + code, 60, 60);

  var item = findItemByCode_(code);
  if (!item || isTruthy_(item.deleted)) fail_('الرمز غير موجود', 404);
  var owner = findById_(SHEET_NAMES.USERS, item.user_id);
  var lock = getItemLockState_(item, owner, null);
  if (!lock.operational) fail_(lock.message, 403);

  var lat = body.latitude !== undefined && body.latitude !== null && body.latitude !== '' ? Number(body.latitude) : '';
  var lng = body.longitude !== undefined && body.longitude !== null && body.longitude !== '' ? Number(body.longitude) : '';
  var acc = body.accuracy !== undefined && body.accuracy !== null && body.accuracy !== '' ? Number(body.accuracy) : '';
  var nowIso = new Date().toISOString();

  insertRow_(SHEET_NAMES.SCANS, {
    item_id: Number(item.id),
    session_id: sessionId,
    latitude: lat,
    longitude: lng,
    accuracy: acc,
    created_at: nowIso
  });

  var chats = readAll_(SHEET_NAMES.CHATS);
  var chat = chats.filter(function (c) {
    return Number(c.item_id) === Number(item.id) && String(c.session_id) === sessionId;
  })[0];

  if (!chat) {
    chat = insertRow_(SHEET_NAMES.CHATS, {
      item_id: Number(item.id),
      session_id: sessionId,
      unread_owner: 1,
      created_at: nowIso,
      updated_at: nowIso
    });
    var sysMsg = item.status === 'lost'
      ? 'تنبيه عاجل: هذا الغرض مُبلغ عنه كمفقود. شكراً لمبادرتك بالتواصل، محادثتك آمنة ومجهولة تماماً.'
      : 'مرحباً بك! هذه المحادثة آمنة ومجهولة تماماً، يمكنك مراسلة المالك هنا دون كشف بياناتك.';
    if (lat !== '' && lng !== '') sysMsg += ' تم إرفاق موقعك الجغرافي لمساعدة المالك.';

    insertRow_(SHEET_NAMES.MESSAGES, {
      chat_id: Number(chat.id),
      sender_type: 'system',
      message: sysMsg,
      lat: lat,
      lng: lng,
      created_at: nowIso
    });
  }

  var cfg = getConfig_();
  notifyOwnerScan_(owner, item.name, lat, lng, cfg.APP_URL + '/dashboard.html?openChat=' + chat.id);
  return { ok: true, success: true, sessionId: sessionId, chatId: Number(chat.id), itemName: item.name };
}

// =============================================================================
// 12. CHAT HANDLERS
// =============================================================================

function verifyChatAccess_(token, chatId, sessionId) {
  var chat = findById_(SHEET_NAMES.CHATS, chatId);
  if (!chat) return null;
  var item = findById_(SHEET_NAMES.ITEMS, chat.item_id);
  if (!item || isTruthy_(item.deleted)) return null;

  if (token) {
    var payload = verifyToken_(token);
    if (payload && Number(payload.id) === Number(item.user_id)) {
      return { chat: chat, item: item, role: 'owner' };
    }
  }
  if (sessionId && String(chat.session_id) === String(sessionId)) {
    return { chat: chat, item: item, role: 'scanner' };
  }
  return null;
}

function handleChatMessages_(body) {
  var access = verifyChatAccess_(body.token, body.chatId, body.sessionId);
  if (!access) fail_('غير مصرح لك بالوصول لهذه المحادثة', 403);

  if (access.role === 'owner' && Number(access.chat.unread_owner || 0) > 0) {
    updateRow_(SHEET_NAMES.CHATS, access.chat._row, { unread_owner: 0 });
  }

  var msgs = readAll_(SHEET_NAMES.MESSAGES)
    .filter(function (m) { return Number(m.chat_id) === Number(access.chat.id); })
    .sort(function (a, b) { return Number(a.id) - Number(b.id); });

  var scans = readAll_(SHEET_NAMES.SCANS)
    .filter(function (s) {
      return Number(s.item_id) === Number(access.item.id) &&
        String(s.session_id) === String(access.chat.session_id) &&
        s.latitude !== '' && s.longitude !== '';
    })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); });

  return {
    ok: true,
    role: access.role,
    itemName: access.item.name,
    scanLocation: scans.length ? { lat: Number(scans[0].latitude), lng: Number(scans[0].longitude) } : null,
    messages: msgs
  };
}

function handleChatSend_(body) {
  var text = String(body.message || '').trim().slice(0, 2000);
  if (!text) fail_('نص الرسالة مطلوب');

  var access = verifyChatAccess_(body.token, body.chatId, body.sessionId);
  if (!access) fail_('غير مصرح لك بإرسال رسائل في هذه المحادثة', 403);

  var owner = findById_(SHEET_NAMES.USERS, access.item.user_id);
  if (access.role === 'scanner') {
    var lock = getItemLockState_(access.item, owner, null);
    if (!lock.operational) fail_(lock.message, 403);
  }

  checkRateLimit_('msg_' + access.chat.id + '_' + access.role, 25, 60);

  var nowIso = new Date().toISOString();
  var lat = body.lat !== undefined && body.lat !== null && body.lat !== '' ? Number(body.lat) : '';
  var lng = body.lng !== undefined && body.lng !== null && body.lng !== '' ? Number(body.lng) : '';

  var saved = insertRow_(SHEET_NAMES.MESSAGES, {
    chat_id: Number(access.chat.id),
    sender_type: access.role,
    message: text,
    lat: lat,
    lng: lng,
    created_at: nowIso
  });

  if (access.role === 'scanner') {
    updateRow_(SHEET_NAMES.CHATS, access.chat._row, {
      updated_at: nowIso,
      unread_owner: Number(access.chat.unread_owner || 0) + 1
    });
    var cfg = getConfig_();
    notifyOwnerMessage_(owner, access.item.name, text, cfg.APP_URL + '/dashboard.html?openChat=' + access.chat.id);
  } else {
    updateRow_(SHEET_NAMES.CHATS, access.chat._row, { updated_at: nowIso, unread_owner: 0 });
  }

  return { ok: true, success: true, message: saved };
}

function handleChatConversations_(body) {
  var user = requireAuth_(body.token, true);
  var myItems = readAll_(SHEET_NAMES.ITEMS).filter(function (i) {
    return Number(i.user_id) === Number(user.id) && !isTruthy_(i.deleted);
  });
  var itemMap = {};
  myItems.forEach(function (i) { itemMap[Number(i.id)] = i; });

  var chats = readAll_(SHEET_NAMES.CHATS).filter(function (c) { return Boolean(itemMap[Number(c.item_id)]); });
  var msgs = readAll_(SHEET_NAMES.MESSAGES);
  var scans = readAll_(SHEET_NAMES.SCANS);

  var convs = chats.map(function (c) {
    var item = itemMap[Number(c.item_id)];
    var cMsgs = msgs.filter(function (m) { return Number(m.chat_id) === Number(c.id); }).sort(function (a, b) { return Number(b.id) - Number(a.id); });
    var cScans = scans.filter(function (s) { return Number(s.item_id) === Number(c.item_id) && String(s.session_id) === String(c.session_id) && s.latitude !== '' && s.longitude !== ''; }).sort(function (a, b) { return Number(b.id) - Number(a.id); });
    return {
      chat_id: Number(c.id),
      session_id: c.session_id,
      unread_owner: Number(c.unread_owner || 0),
      updated_at: c.updated_at,
      item_id: Number(item.id),
      item_name: item.name,
      item_category: item.category,
      last_message: cMsgs.length ? cMsgs[0].message : '',
      message_count: cMsgs.length,
      scan_lat: cScans.length ? Number(cScans[0].latitude) : null,
      scan_lng: cScans.length ? Number(cScans[0].longitude) : null
    };
  }).sort(function (a, b) {
    return new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime();
  });

  return { ok: true, conversations: convs };
}

function handleChatDelete_(body) {
  var user = requireAuth_(body.token);
  var chat = findById_(SHEET_NAMES.CHATS, body.chatId);
  if (!chat) fail_('المحادثة غير موجودة', 404);
  var item = findById_(SHEET_NAMES.ITEMS, chat.item_id);
  if (!item || Number(item.user_id) !== Number(user.id)) fail_('غير مصرح', 403);

  var sheet = getSheet_(SHEET_NAMES.MESSAGES);
  var rows = readAll_(SHEET_NAMES.MESSAGES);
  var toDel = [];
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].chat_id) === String(chat.id)) toDel.push(rows[i]._row);
  }
  toDel.sort(function (a, b) { return b - a; });
  toDel.forEach(function (r) { sheet.deleteRow(r); });
  getSheet_(SHEET_NAMES.CHATS).deleteRow(chat._row);
  return { ok: true, success: true, message: 'تم حذف المحادثة بنجاح' };
}

// =============================================================================
// 13. ADMIN & SUPER ADMIN HANDLERS (FULL PER-ACCOUNT CONTROL + REFERRALS)
// =============================================================================

function handleAdminOverview_(body) {
  var admin = requireAdmin_(body.token);
  var users = readAll_(SHEET_NAMES.USERS);
  var reqs = readAll_(SHEET_NAMES.REQUESTS);
  var refs = readAll_(SHEET_NAMES.REFERRALS);
  var reds = readAll_(SHEET_NAMES.REFERRAL_REDEMPTIONS);

  var pending = reqs.filter(function (r) { return r.status === 'pending'; }).length;
  var approved = reqs.filter(function (r) { return r.status === 'approved'; }).length;
  var activePaid = 0, activeTrial = 0, expiringSoon = 0, expired = 0;

  users.forEach(function (u) {
    var t = getSubscriptionTiming_(u);
    if (t.state === 'trial') activeTrial++;
    else if (t.state === 'active') activePaid++;
    else if (t.state === 'expiring_soon') {
      if (t.isTrial) activeTrial++; else activePaid++;
      expiringSoon++;
    } else if (t.state === 'expired') expired++;
  });

  return {
    ok: true,
    admin: { id: Number(admin.id), name: admin.name, email: admin.email, role: admin.role, isSuperAdmin: admin.role === 'super_admin' },
    stats: {
      pendingRequests: pending,
      approvedRequests: approved,
      totalUsers: users.length,
      activePaidUsers: activePaid,
      activeTrialUsers: activeTrial,
      expiringSoonUsers: expiringSoon,
      expiredUsers: expired,
      activeReferrals: refs.filter(function (r) { return isTruthy_(r.active); }).length,
      rewardedReferrals: reds.filter(function (x) { return x.status === 'rewarded'; }).length
    }
  };
}

function handleAdminRequests_(body) {
  requireAdmin_(body.token);
  var status = String(body.status || 'all');
  var users = readAll_(SHEET_NAMES.USERS);
  var userMap = {};
  users.forEach(function (u) { userMap[Number(u.id)] = u; });

  var reqs = readAll_(SHEET_NAMES.REQUESTS);
  if (['pending', 'approved', 'rejected'].indexOf(status) !== -1) {
    reqs = reqs.filter(function (r) { return r.status === status; });
  }

  var enriched = reqs.map(function (r) {
    var u = userMap[Number(r.user_id)] || {};
    var rev = r.reviewed_by ? (userMap[Number(r.reviewed_by)] || {}) : {};
    return {
      id: Number(r.id),
      user_id: Number(r.user_id),
      user_name: u.name || '-',
      user_email: u.email || '-',
      user_phone: u.phone || '',
      plan_id: r.plan_id,
      billing_cycle: r.billing_cycle,
      amount: r.amount,
      original_amount: r.original_amount || r.amount,
      discount_percent: Number(r.discount_percent || 0),
      referral_code: r.referral_code || '',
      currency: r.currency || 'EGP',
      target_number: r.target_number,
      sender_account: r.sender_account,
      reference_note: r.reference_note || '',
      status: r.status,
      admin_note: r.admin_note || '',
      reviewer_name: rev.name || '',
      created_at: r.created_at
    };
  }).sort(function (a, b) {
    if (a.status === 'pending' && b.status !== 'pending') return -1;
    if (b.status === 'pending' && a.status !== 'pending') return 1;
    return Number(b.id) - Number(a.id);
  });
  return { ok: true, requests: enriched };
}

function rewardReferrerOnApproval_(referredUser) {
  var reds = readAll_(SHEET_NAMES.REFERRAL_REDEMPTIONS).filter(function (x) {
    return Number(x.referred_user_id) === Number(referredUser.id) && x.status === 'pending_conversion';
  });
  if (!reds.length) return null;

  var red = reds[0];
  var bonusDays = Math.max(0, Number(red.referrer_bonus_days || 0));
  var nowIso = new Date().toISOString();
  updateRow_(SHEET_NAMES.REFERRAL_REDEMPTIONS, red._row, { status: 'rewarded', rewarded_at: nowIso });

  if (Number(red.referrer_user_id) > 0 && bonusDays > 0) {
    var referrer = findById_(SHEET_NAMES.USERS, red.referrer_user_id);
    if (referrer) {
      var now = Date.now();
      var curExp = referrer.subscription_expires_at ? new Date(referrer.subscription_expires_at).getTime() : 0;
      var baseMs = ((referrer.subscription_status === 'active' || referrer.subscription_status === 'trial') && !isNaN(curExp) && curExp > now) ? curExp : now;
      var newPlan = (referrer.plan_id && referrer.plan_id !== 'free' && curExp > now) ? referrer.plan_id : 'pro';
      var newExp = new Date(baseMs + bonusDays * 86400000).toISOString();
      updateRow_(SHEET_NAMES.USERS, referrer._row, {
        plan_id: newPlan,
        subscription_status: (referrer.subscription_status === 'trial' && curExp > now) ? 'trial' : 'active',
        subscription_expires_at: newExp
      });
      insertRow_(SHEET_NAMES.LOGS, {
        user_id: Number(referrer.id),
        plan_id: newPlan,
        amount: 0,
        currency: 'EGP',
        billing_cycle: 'ref+' + bonusDays + 'd',
        status: 'paid',
        reference_code: 'REF-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
        created_at: nowIso
      });
      var rEnt = getUserEntitlements_(referrer);
      if (referrer.telegram_chat_id && rEnt.telegramAlerts) {
        sendTelegramMessage_(referrer.telegram_chat_id, '<b>مكافأة إحالة جديدة!</b>\nاشترك صديق عبر كودك وتمت إضافة <b>' + bonusDays + ' أيام مجانية</b> إلى حسابك في واجد.');
      }
      return { referrerId: Number(referrer.id), bonusDays: bonusDays };
    }
  }
  return null;
}

function handleAdminApproveRequest_(body) {
  var admin = requireAdmin_(body.token);
  var reqRow = findById_(SHEET_NAMES.REQUESTS, body.id);
  if (!reqRow) fail_('الطلب غير موجود', 404);
  if (reqRow.status !== 'pending') fail_('تمت مراجعة هذا الطلب مسبقاً');

  var plan = PLANS[reqRow.plan_id];
  if (!plan) fail_('الباقة غير صالحة');
  var user = findById_(SHEET_NAMES.USERS, reqRow.user_id);
  if (!user) fail_('المستخدم غير موجود', 404);

  var days = reqRow.billing_cycle === 'yearly' ? 365 : 30;
  var now = Date.now();
  var curExp = user.subscription_expires_at ? new Date(user.subscription_expires_at).getTime() : 0;
  var baseMs = (user.plan_id === plan.id && user.subscription_status === 'active' && curExp > now) ? curExp : now;
  var expiresAt = new Date(baseMs + days * 86400000).toISOString();
  var note = String(body.adminNote || 'تم التحقق من التحويل وتفعيل الاشتراك').trim().slice(0, 500);

  updateRow_(SHEET_NAMES.REQUESTS, reqRow._row, {
    status: 'approved',
    admin_note: note,
    reviewed_by: Number(admin.id),
    reviewed_at: new Date().toISOString()
  });

  updateRow_(SHEET_NAMES.USERS, user._row, {
    plan_id: plan.id,
    subscription_status: 'active',
    subscription_expires_at: expiresAt
  });

  insertRow_(SHEET_NAMES.LOGS, {
    user_id: Number(user.id),
    plan_id: plan.id,
    amount: reqRow.amount,
    currency: reqRow.currency || 'EGP',
    billing_cycle: reqRow.billing_cycle,
    status: 'paid',
    reference_code: 'ACT-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
    created_at: new Date().toISOString()
  });

  // Trigger deferred referral reward ONLY after real payment approval!
  var rewardInfo = rewardReferrerOnApproval_(user);
  logAdminAudit_(admin.id, user.id, 'approve_request', 'plan=' + plan.id + ', amount=' + reqRow.amount + (rewardInfo ? ', ref_reward=' + rewardInfo.bonusDays + 'd' : ''));

  if (user.telegram_chat_id) {
    sendTelegramMessage_(user.telegram_chat_id, '<b>تم تفعيل اشتراكك في منصة واجد بنجاح</b>\n\nالباقة: <b>' + escapeHtml_(plan.name) + '</b> — عادت جميع رموز QR الخاصة بك للعمل فوراً.');
  }

  return { ok: true, success: true, message: 'تم تأكيد التحويل وتفعيل ' + plan.name + ' للمستخدم بنجاح' + (rewardInfo ? ' (ومكافأة المُحيل +' + rewardInfo.bonusDays + ' يوم)' : '') };
}

function handleAdminRejectRequest_(body) {
  var admin = requireAdmin_(body.token);
  var reqRow = findById_(SHEET_NAMES.REQUESTS, body.id);
  if (!reqRow) fail_('الطلب غير موجود', 404);
  if (reqRow.status !== 'pending') fail_('تمت مراجعة هذا الطلب مسبقاً');

  var reason = String(body.adminNote || 'تعذر التحقق من وصول مبلغ التحويل على إنستا باي').trim().slice(0, 500);
  updateRow_(SHEET_NAMES.REQUESTS, reqRow._row, {
    status: 'rejected',
    admin_note: reason,
    reviewed_by: Number(admin.id),
    reviewed_at: new Date().toISOString()
  });
  logAdminAudit_(admin.id, reqRow.user_id, 'reject_request', reason);
  return { ok: true, success: true, message: 'تم رفض الطلب وتسجيل السبب' };
}

function handleAdminSubscriptions_(body) {
  requireAdmin_(body.token);
  var filter = String(body.filter || 'all');
  var q = String(body.q || '').trim().toLowerCase();
  var items = readAll_(SHEET_NAMES.ITEMS);
  var users = readAll_(SHEET_NAMES.USERS);

  if (q) {
    users = users.filter(function (u) {
      return String(u.name || '').toLowerCase().indexOf(q) !== -1 ||
        String(u.email || '').toLowerCase().indexOf(q) !== -1 ||
        String(u.phone || '').toLowerCase().indexOf(q) !== -1;
    });
  }

  var subs = users.map(function (u) {
    var ent = getUserEntitlements_(u);
    return {
      id: Number(u.id),
      name: u.name,
      email: u.email,
      phone: u.phone || '',
      role: u.role || 'user',
      account_status: String(u.account_status || 'active'),
      plan_id: u.plan_id || 'free',
      subscription_status: u.subscription_status || 'active',
      subscription_expires_at: u.subscription_expires_at || null,
      print_count: ent.printsUsed,
      extra_prints: ent.extraPrints,
      referral_code: u.referral_code || '',
      referred_by_code: u.referred_by_code || '',
      items_count: items.filter(function (i) { return Number(i.user_id) === Number(u.id) && !isTruthy_(i.deleted); }).length,
      deleted_items_count: items.filter(function (i) { return Number(i.user_id) === Number(u.id) && isTruthy_(i.deleted); }).length,
      timing: getSubscriptionTiming_(u),
      entitlements: ent
    };
  });

  if (['active', 'trial', 'expiring_soon', 'expired', 'free'].indexOf(filter) !== -1) {
    subs = subs.filter(function (s) { return s.timing.state === filter; });
  }

  var weight = { expired: 0, expiring_soon: 1, trial: 2, active: 3, free: 4 };
  subs.sort(function (a, b) { return (weight[a.timing.state] || 9) - (weight[b.timing.state] || 9); });
  return { ok: true, subscriptions: subs };
}

function handleAdminUsers_(body) {
  var res = handleAdminSubscriptions_({ token: body.token, filter: 'all', q: body.q || '' });
  return { ok: true, users: res.subscriptions };
}

function handleAdminGetUserDetail_(body) {
  requireAdmin_(body.token);
  var user = findById_(SHEET_NAMES.USERS, body.id);
  if (!user) fail_('المستخدم غير موجود', 404);

  var ent = getUserEntitlements_(user);
  var items = readAll_(SHEET_NAMES.ITEMS)
    .filter(function (i) { return Number(i.user_id) === Number(user.id); })
    .map(function (i) {
      return {
        id: Number(i.id),
        public_code: i.public_code,
        name: i.name,
        category: i.category,
        status: i.status,
        deleted: isTruthy_(i.deleted),
        deleted_at: i.deleted_at || ''
      };
    });
  var printLogs = readAll_(SHEET_NAMES.PRINT_LOGS)
    .filter(function (p) { return Number(p.user_id) === Number(user.id); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, 20);
  var auditLogs = readAll_(SHEET_NAMES.AUDIT_LOGS)
    .filter(function (a) { return Number(a.target_user_id) === Number(user.id); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, 15);

  return {
    ok: true,
    user: {
      id: Number(user.id),
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      role: user.role || 'user',
      account_status: String(user.account_status || 'active'),
      plan_id: user.plan_id || 'free',
      subscription_status: user.subscription_status || 'active',
      subscription_expires_at: user.subscription_expires_at || null,
      telegram_chat_id: user.telegram_chat_id || '',
      referral_code: user.referral_code || '',
      referred_by_code: user.referred_by_code || '',
      timing: getSubscriptionTiming_(user),
      entitlements: ent
    },
    items: items,
    printLogs: printLogs,
    auditLogs: auditLogs
  };
}

/**
 * Granular per-account feature toggles for Admin!
 * Overrides support: true (force on), false (force off), null (inherit from plan).
 */
function handleAdminUpdateUserControls_(body) {
  var admin = requireAdmin_(body.token);
  var user = findById_(SHEET_NAMES.USERS, body.id);
  if (!user) fail_('المستخدم غير موجود', 404);
  if (user.role === 'super_admin' && admin.role !== 'super_admin') {
    fail_('غير مصرح بتعديل صلاحيات الحساب الرئيسي', 403);
  }

  var patch = {};
  var ov = parseOverrides_(user.feature_overrides);

  if (body.accountStatus === 'active' || body.accountStatus === 'suspended') {
    if (user.role === 'super_admin' && body.accountStatus === 'suspended') {
      fail_('لا يمكن إيقاف الحساب الرئيسي');
    }
    patch.account_status = body.accountStatus;
    ov.accountLocked = (body.accountStatus === 'suspended');
  }

  if (body.extraPrints !== undefined && body.extraPrints !== '') {
    var ep = Math.max(0, Math.min(10000, Number(body.extraPrints) || 0));
    patch.extra_prints = ep;
  }

  if (body.resetPrintCount === true) {
    patch.print_count = 0;
  }

  var incoming = body.overrides || {};
  var allowedKeys = ['telegramAlerts', 'printStudioPro', 'lostMode', 'batchPrint', 'unlimitedPrints', 'forceQrPause', 'referralEnabled'];
  allowedKeys.forEach(function (k) {
    if (incoming.hasOwnProperty(k)) {
      if (incoming[k] === true || incoming[k] === false) ov[k] = incoming[k];
      else delete ov[k]; // null / 'inherit' restores plan default
    }
  });

  patch.feature_overrides = JSON.stringify(ov);
  updateRow_(SHEET_NAMES.USERS, user._row, patch);
  logAdminAudit_(admin.id, user.id, 'update_controls', JSON.stringify(patch));

  return { ok: true, message: 'تم حفظ إعدادات وتحكمات الحساب بنجاح', overrides: ov };
}

function handleAdminToggleItem_(body) {
  var admin = requireAdmin_(body.token);
  var item = findById_(SHEET_NAMES.ITEMS, body.itemId);
  if (!item) fail_('الرمز غير موجود', 404);

  var op = String(body.operation || '');
  if (op === 'restore') {
    updateRow_(SHEET_NAMES.ITEMS, item._row, { deleted: false, deleted_at: '', status: 'active' });
    if (item.public_code) CacheService.getScriptCache().remove('miss_' + item.public_code);
    logAdminAudit_(admin.id, item.user_id, 'restore_item', 'item_id=' + item.id);
    return { ok: true, message: 'تمت استعادة رمز الـ QR بنجاح' };
  } else if (op === 'disable') {
    updateRow_(SHEET_NAMES.ITEMS, item._row, { status: 'disabled' });
    logAdminAudit_(admin.id, item.user_id, 'disable_item', 'item_id=' + item.id);
    return { ok: true, message: 'تم تعطيل رمز الـ QR' };
  } else if (op === 'enable') {
    updateRow_(SHEET_NAMES.ITEMS, item._row, { status: 'active', deleted: false, deleted_at: '' });
    if (item.public_code) CacheService.getScriptCache().remove('miss_' + item.public_code);
    logAdminAudit_(admin.id, item.user_id, 'enable_item', 'item_id=' + item.id);
    return { ok: true, message: 'تم تفعيل رمز الـ QR' };
  } else if (op === 'soft_delete') {
    updateRow_(SHEET_NAMES.ITEMS, item._row, { deleted: true, deleted_at: new Date().toISOString(), status: 'disabled' });
    logAdminAudit_(admin.id, item.user_id, 'soft_delete_item', 'item_id=' + item.id);
    return { ok: true, message: 'تم الحذف الناعم (deleted=true) مع حفظ البيانات' };
  }
  fail_('إجراء غير صالح');
}

function handleAdminExtendUser_(body) {
  var admin = requireAdmin_(body.token);
  var user = findById_(SHEET_NAMES.USERS, body.id);
  if (!user) fail_('المستخدم غير موجود', 404);
  var days = Number(body.days || 30);
  if (isNaN(days) || days < 1 || days > 3650) fail_('عدد الأيام غير صالح');

  var targetPlanId = (body.planId && PLANS[body.planId] && body.planId !== 'free')
    ? body.planId
    : (user.plan_id && user.plan_id !== 'free' ? user.plan_id : 'pro');
  var plan = PLANS[targetPlanId];

  var now = Date.now();
  var curExp = user.subscription_expires_at ? new Date(user.subscription_expires_at).getTime() : 0;
  var baseMs = ((user.subscription_status === 'active' || user.subscription_status === 'trial') && !isNaN(curExp) && curExp > now) ? curExp : now;
  var newExpiresAt = new Date(baseMs + days * 86400000).toISOString();

  updateRow_(SHEET_NAMES.USERS, user._row, {
    plan_id: plan.id,
    subscription_status: 'active',
    subscription_expires_at: newExpiresAt
  });
  insertRow_(SHEET_NAMES.LOGS, {
    user_id: Number(user.id),
    plan_id: plan.id,
    amount: 0,
    currency: 'EGP',
    billing_cycle: days + 'd',
    status: 'paid',
    reference_code: 'EXT-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
    created_at: new Date().toISOString()
  });
  logAdminAudit_(admin.id, user.id, 'extend_subscription', 'plan=' + plan.id + ', days=' + days);
  return { ok: true, success: true, message: 'تم تمديد باقة (' + plan.name + ') بمقدار ' + days + ' يوماً', expiresAt: newExpiresAt };
}

function handleAdminExpireUser_(body) {
  var admin = requireAdmin_(body.token);
  var user = findById_(SHEET_NAMES.USERS, body.id);
  if (!user) fail_('المستخدم غير موجود', 404);
  if (user.plan_id === 'free') fail_('المستخدم على الباقة المجانية بالفعل');
  updateRow_(SHEET_NAMES.USERS, user._row, {
    subscription_status: 'expired',
    subscription_expires_at: new Date().toISOString()
  });
  logAdminAudit_(admin.id, user.id, 'expire_subscription', 'manual lock');
  return { ok: true, success: true, message: 'تم قفل وإغلاق اشتراك (' + user.name + ') وإيقاف رموزه بنجاح' };
}

function handleAdminSetUserPlan_(body) {
  var admin = requireAdmin_(body.token);
  var user = findById_(SHEET_NAMES.USERS, body.id);
  if (!user) fail_('المستخدم غير موجود', 404);
  var plan = PLANS[body.planId];
  if (!plan) fail_('الباقة غير صالحة');
  var days = Number(body.days || 30);
  if (plan.id !== 'free' && (isNaN(days) || days < 1 || days > 3650)) fail_('عدد الأيام غير صالح (1 إلى 3650)');
  var exp = plan.id === 'free' ? '' : new Date(Date.now() + days * 86400000).toISOString();
  updateRow_(SHEET_NAMES.USERS, user._row, { plan_id: plan.id, subscription_status: 'active', subscription_expires_at: exp });
  logAdminAudit_(admin.id, user.id, 'set_plan', 'plan=' + plan.id + ', days=' + days);
  return { ok: true, success: true, message: 'تم تحديث باقة المستخدم إلى ' + plan.name };
}

function handleAdminListAdmins_(body) {
  requireSuperAdmin_(body.token);
  var admins = readAll_(SHEET_NAMES.USERS)
    .filter(function (u) { return u.role === 'super_admin' || u.role === 'admin'; })
    .map(function (u) {
      return { id: Number(u.id), name: u.name, email: u.email, role: u.role, created_at: u.created_at };
    });
  return { ok: true, admins: admins };
}

function handleAdminAddAdmin_(body) {
  var sa = requireSuperAdmin_(body.token);
  var email = String(body.email || '').toLowerCase().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail_('يرجى إدخال بريد إلكتروني صحيح');

  var users = readAll_(SHEET_NAMES.USERS);
  var existing = users.filter(function (u) { return String(u.email).toLowerCase() === email; })[0];
  if (existing) {
    if (existing.role === 'super_admin') fail_('هذا الحساب هو المسؤول الرئيسي بالفعل');
    if (existing.role === 'admin') fail_('هذا الحساب مضاف كمسؤول بالفعل');
    updateRow_(SHEET_NAMES.USERS, existing._row, { role: 'admin' });
    logAdminAudit_(sa.id, existing.id, 'grant_admin', email);
    return { ok: true, success: true, message: 'تمت ترقية الحساب (' + email + ') إلى مسؤول تفعيل بنجاح' };
  }

  var name = String(body.name || '').trim();
  var password = String(body.password || '');
  if (name.length < 2) fail_('هذا البريد غير مسجل؛ يرجى إدخال الاسم وكلمة المرور');
  if (password.length < 6) fail_('كلمة المرور يجب أن لا تقل عن 6 أحرف');

  var salt = Utilities.getUuid().replace(/-/g, '');
  var newAdmin = insertRow_(SHEET_NAMES.USERS, {
    name: name,
    email: email,
    password_hash: hashPassword_(password, salt),
    salt: salt,
    phone: '',
    role: 'admin',
    plan_id: 'business',
    subscription_status: 'active',
    subscription_expires_at: '',
    telegram_chat_id: '',
    telegram_link_token: Utilities.getUuid().replace(/-/g, ''),
    created_at: new Date().toISOString(),
    trial_used: 1,
    print_count: 0,
    extra_prints: 0,
    referral_code: generateUniqueReferralCode_(),
    referred_by_code: '',
    account_status: 'active',
    feature_overrides: '{}'
  });
  ensureUserReferralRow_(newAdmin);
  logAdminAudit_(sa.id, newAdmin.id, 'create_admin', email);
  return { ok: true, success: true, message: 'تم إنشاء حساب المسؤول (' + email + ') بنجاح' };
}

function handleAdminRevokeAdmin_(body) {
  var superAdmin = requireSuperAdmin_(body.token);
  var target = findById_(SHEET_NAMES.USERS, body.id);
  if (!target) fail_('المستخدم غير موجود', 404);
  if (Number(target.id) === Number(superAdmin.id) || target.role === 'super_admin') {
    fail_('لا يمكن إزالة صلاحية الحساب الرئيسي', 403);
  }
  updateRow_(SHEET_NAMES.USERS, target._row, { role: 'user' });
  logAdminAudit_(superAdmin.id, target.id, 'revoke_admin', target.email);
  return { ok: true, success: true, message: 'تمت إزالة صلاحية المسؤول بنجاح' };
}

// Admin Referral Management
function handleAdminReferralsList_(body) {
  requireAdmin_(body.token);
  var users = readAll_(SHEET_NAMES.USERS);
  var userMap = {};
  users.forEach(function (u) { userMap[Number(u.id)] = u; });
  var reds = readAll_(SHEET_NAMES.REFERRAL_REDEMPTIONS);

  var refs = readAll_(SHEET_NAMES.REFERRALS).map(function (r) {
    var owner = r.owner_user_id ? userMap[Number(r.owner_user_id)] : null;
    var rReds = reds.filter(function (x) { return normalizeCode_(x.referral_code) === normalizeCode_(r.code); });
    return {
      id: Number(r.id),
      code: r.code,
      type: r.type,
      owner_name: owner ? owner.name : 'حملة إدارية',
      discount_percent: Number(r.discount_percent || 0),
      referee_bonus_days: Number(r.referee_bonus_days || 0),
      referrer_bonus_days: Number(r.referrer_bonus_days || 0),
      max_uses: Number(r.max_uses || 0),
      uses_count: Number(r.uses_count || 0),
      rewarded_count: rReds.filter(function (x) { return x.status === 'rewarded'; }).length,
      expires_at: r.expires_at || '',
      active: isTruthy_(r.active),
      notes: r.notes || '',
      created_at: r.created_at
    };
  }).sort(function (a, b) {
    if (a.type === 'campaign' && b.type !== 'campaign') return -1;
    if (b.type === 'campaign' && a.type !== 'campaign') return 1;
    return Number(b.id) - Number(a.id);
  });
  return { ok: true, referrals: refs };
}

function handleAdminReferralCreate_(body) {
  var admin = requireAdmin_(body.token);
  var code = normalizeCode_(body.code);
  if (!/^[A-Z0-9-]{3,24}$/.test(code)) fail_('صيغة الكود غير صالحة (3-24 حرف إنجليزي أو رقم أو شرطة)');

  var exists = readAll_(SHEET_NAMES.REFERRALS).some(function (r) { return normalizeCode_(r.code) === code; });
  if (exists) fail_('هذا الكود موجود بالفعل');

  var disc = Math.max(0, Math.min(80, Number(body.discountPercent || 0)));
  var refBonus = Math.max(0, Math.min(365, Number(body.refereeBonusDays || 0)));
  var ownerBonus = Math.max(0, Math.min(365, Number(body.referrerBonusDays || 0)));
  var maxUses = Math.max(0, Number(body.maxUses || 0));
  var expiresAt = body.expiresAt ? String(body.expiresAt).trim() : '';

  var row = insertRow_(SHEET_NAMES.REFERRALS, {
    code: code,
    type: 'campaign',
    owner_user_id: Number(body.ownerUserId || 0),
    discount_percent: disc,
    referee_bonus_days: refBonus,
    referrer_bonus_days: ownerBonus,
    max_uses: maxUses,
    uses_count: 0,
    expires_at: expiresAt,
    active: true,
    notes: String(body.notes || '').trim().slice(0, 200),
    created_by: Number(admin.id),
    created_at: new Date().toISOString()
  });
  logAdminAudit_(admin.id, Number(body.ownerUserId || 0), 'create_referral', code + ' (' + disc + '%)');
  return { ok: true, message: 'تم إنشاء كود الإحالة/الخصم (' + code + ') بنجاح', referral: row };
}

function handleAdminReferralToggle_(body) {
  var admin = requireAdmin_(body.token);
  var ref = findById_(SHEET_NAMES.REFERRALS, body.id);
  if (!ref) fail_('الكود غير موجود', 404);
  var nextActive = body.active !== undefined ? Boolean(body.active) : !isTruthy_(ref.active);
  updateRow_(SHEET_NAMES.REFERRALS, ref._row, { active: nextActive });
  logAdminAudit_(admin.id, Number(ref.owner_user_id || 0), 'toggle_referral', ref.code + ' -> ' + nextActive);
  return { ok: true, message: nextActive ? 'تم تفعيل الكود' : 'تم إيقاف الكود', active: nextActive };
}

function handleAdminReferralRedemptions_(body) {
  requireAdmin_(body.token);
  var users = readAll_(SHEET_NAMES.USERS);
  var userMap = {};
  users.forEach(function (u) { userMap[Number(u.id)] = u; });

  var reds = readAll_(SHEET_NAMES.REFERRAL_REDEMPTIONS).map(function (x) {
    var ru = userMap[Number(x.referred_user_id)] || {};
    var ow = userMap[Number(x.referrer_user_id)] || {};
    return {
      id: Number(x.id),
      referral_code: x.referral_code,
      referrer_name: ow.name || 'حملة إدارية',
      referred_name: ru.name || '-',
      referred_email: ru.email || '-',
      status: x.status,
      discount_percent: Number(x.discount_percent || 0),
      referee_bonus_days: Number(x.referee_bonus_days || 0),
      referrer_bonus_days: Number(x.referrer_bonus_days || 0),
      rewarded_at: x.rewarded_at || '',
      created_at: x.created_at
    };
  }).sort(function (a, b) { return Number(b.id) - Number(a.id); });
  return { ok: true, redemptions: reds };
}

// =============================================================================
// 14. TELEGRAM BOT HELPERS (BOTFATHER -> /start -> ONE-TIME 10-MIN CODE)
// =============================================================================

function escapeHtml_(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sendTelegramMessage_(chatId, text) {
  var cfg = getConfig_();
  if (!cfg.TELEGRAM_BOT_TOKEN || !chatId) return { ok: false, simulated: true };
  try {
    var resp = UrlFetchApp.fetch('https://api.telegram.org/bot' + cfg.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ chat_id: String(chatId), text: text, parse_mode: 'HTML' }),
      muteHttpExceptions: true
    });
    return JSON.parse(resp.getContentText());
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function issueTelegramLinkCode_(chatId, username) {
  var existingCodes = readAll_(SHEET_NAMES.TG_CODES);
  var existingSet = {};
  for (var i = 0; i < existingCodes.length; i++) {
    existingSet[normalizeCode_(existingCodes[i].code)] = true;
    // Invalidate old unused codes for the same chat
    if (String(existingCodes[i].telegram_chat_id) === String(chatId) && !isTruthy_(existingCodes[i].used)) {
      updateRow_(SHEET_NAMES.TG_CODES, existingCodes[i]._row, { used: true });
    }
  }
  var code = '';
  for (var a = 0; a < 20; a++) {
    var candidate = 'WGD-' + generateClearCode_('', 4) + '-' + generateClearCode_('', 4);
    if (!existingSet[candidate]) { code = candidate; break; }
  }
  if (!code) code = 'WGD-' + Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase();

  insertRow_(SHEET_NAMES.TG_CODES, {
    code: code,
    telegram_chat_id: String(chatId),
    telegram_username: String(username || '').slice(0, 80),
    expires_at: new Date(Date.now() + TG_CODE_TTL_MS).toISOString(),
    used: false,
    used_by_user_id: '',
    created_at: new Date().toISOString()
  });
  return code;
}

function handleTelegramUpdate_(update) {
  var msg = update && update.message;
  if (!msg || !msg.text || !msg.chat) return;
  var text = String(msg.text).trim();
  var chatId = String(msg.chat.id);
  var username = (msg.from && msg.from.username) ? msg.from.username : '';

  if (text.indexOf('/start') === 0 || text.indexOf('/code') === 0) {
    var code = issueTelegramLinkCode_(chatId, username);
    sendTelegramMessage_(
      chatId,
      'أهلاً بك في بوت <b>منصة واجد (Waged)</b>!\n\n' +
      'كود ربط حسابك (صالح لمدة <b>10 دقائق</b> ويُستخدم مرة واحدة):\n' +
      '<code>' + code + '</code>\n\n' +
      'انسخ هذا الكود وألصقه في:\n<b>لوحة التحكم ← الإعدادات ← ربط بوت تليجرام</b>'
    );
  }
}

function notifyOwnerScan_(owner, itemName, lat, lng, chatUrl) {
  if (!owner || !owner.telegram_chat_id) return;
  var ent = getUserEntitlements_(owner);
  if (!ent.telegramAlerts || ent.accountLocked) return;

  var nLat = Number(lat);
  var nLng = Number(lng);
  var validCoords = lat !== '' && lng !== '' && isFinite(nLat) && isFinite(nLng) && nLat >= -90 && nLat <= 90 && nLng >= -180 && nLng <= 180;
  var loc = validCoords
    ? '<a href="https://www.google.com/maps?q=' + encodeURIComponent(nLat) + ',' + encodeURIComponent(nLng) + '">عرض الموقع على الخريطة</a>'
    : 'غير محدد';
  sendTelegramMessage_(owner.telegram_chat_id,
    '<b>تنبيه مسح جديد — منصة واجد</b>\n<b>الغرض:</b> ' + escapeHtml_(itemName) +
    '\n<b>الموقع:</b> ' + loc +
    '\n<a href="' + chatUrl + '">فتح المحادثة الفورية</a>'
  );
}

function notifyOwnerMessage_(owner, itemName, snippet, chatUrl) {
  if (!owner || !owner.telegram_chat_id) return;
  var ent = getUserEntitlements_(owner);
  if (!ent.telegramAlerts || ent.accountLocked) return;

  sendTelegramMessage_(owner.telegram_chat_id,
    '<b>رسالة جديدة — منصة واجد</b>\n<b>الغرض:</b> ' + escapeHtml_(itemName) +
    '\n<i>"' + escapeHtml_(String(snippet).slice(0, 250)) + '"</i>' +
    '\n<a href="' + chatUrl + '">الرد المباشر</a>'
  );
}

function notifyAdminsPayment_(userName, planName, amount, senderAccount, refCode, discountPct) {
  var cfg = getConfig_();
  var admins = readAll_(SHEET_NAMES.USERS).filter(function (u) {
    return (u.role === 'super_admin' || u.role === 'admin') && u.telegram_chat_id;
  });
  var discLine = refCode ? ('\n<b>كود إحالة/خصم:</b> <code>' + escapeHtml_(refCode) + '</code> (-' + discountPct + '%)') : '';
  var msg = '<b>طلب تفعيل اشتراك جديد (إنستا باي)</b>\n' +
    '<b>المستخدم:</b> ' + escapeHtml_(userName) + '\n' +
    '<b>الباقة:</b> ' + escapeHtml_(planName) + '\n' +
    '<b>المبلغ:</b> ' + amount + ' ج.م' + discLine + '\n' +
    '<b>حساب المحول:</b> <code>' + escapeHtml_(senderAccount) + '</code>\n' +
    '<a href="' + cfg.APP_URL + '/admin.html">فتح لوحة التفعيل</a>';
  admins.forEach(function (a) { sendTelegramMessage_(a.telegram_chat_id, msg); });
}
