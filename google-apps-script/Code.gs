/**
 * =============================================================================
 * Waged Platform (منصة واجد) — Complete Google Apps Script Backend
 * Database: Private Google Sheet (never shared publicly!)
 * Frontend: GitHub Pages (https://parotedu.github.io/waged-platform/)
 * =============================================================================
 *
 * SETUP INSTRUCTIONS:
 * 1. Create a brand new Google Sheet (keep it PRIVATE / Restricted to you).
 * 2. Open Extensions > Apps Script.
 * 3. Delete any code in Code.gs and paste this entire file. Save (Ctrl+S / Cmd+S).
 * 4. Select `setupWagedSheet` from the function dropdown and click Run (grant permissions).
 * 5. (Recommended) Go to Project Settings > Script Properties and customize:
 *    - SUPER_ADMIN_EMAIL (default: admin@waged.app)
 *    - SUPER_ADMIN_PASSWORD (default: WagedAdmin@2026!) — CHANGE THIS!
 *    - INSTAPAY_NUMBER (default: 01557527365)
 *    - APP_URL (e.g. https://parotedu.github.io/waged-platform)
 *    - TELEGRAM_BOT_TOKEN (optional)
 *    - TELEGRAM_BOT_USERNAME (optional, without @)
 * 6. Click Deploy > New deployment > Select type: Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 7. Copy the Web App URL (ends with /exec) and paste it into `docs/js/config.js`.
 */

var SHEET_NAMES = {
  USERS: 'Users',
  ITEMS: 'Items',
  SCANS: 'Scans',
  CHATS: 'Chats',
  MESSAGES: 'Messages',
  REQUESTS: 'SubscriptionRequests',
  LOGS: 'SubscriptionLogs'
};

var SCHEMAS = {
  Users: ['id', 'name', 'email', 'password_hash', 'salt', 'phone', 'role', 'plan_id', 'subscription_status', 'subscription_expires_at', 'telegram_chat_id', 'telegram_link_token', 'created_at'],
  Items: ['id', 'user_id', 'public_code', 'name', 'category', 'custom_message', 'status', 'require_location', 'created_at'],
  Scans: ['id', 'item_id', 'session_id', 'latitude', 'longitude', 'accuracy', 'created_at'],
  Chats: ['id', 'item_id', 'session_id', 'unread_owner', 'created_at', 'updated_at'],
  Messages: ['id', 'chat_id', 'sender_type', 'message', 'lat', 'lng', 'created_at'],
  SubscriptionRequests: ['id', 'user_id', 'plan_id', 'billing_cycle', 'amount', 'currency', 'payment_method', 'target_number', 'sender_account', 'reference_note', 'status', 'admin_note', 'reviewed_by', 'reviewed_at', 'created_at'],
  SubscriptionLogs: ['id', 'user_id', 'plan_id', 'amount', 'currency', 'billing_cycle', 'status', 'reference_code', 'created_at']
};

var PLANS = {
  free: {
    id: 'free',
    name: 'الباقة المجانية',
    badge: 'مجانية للأبد',
    priceMonthly: 0,
    priceYearly: 0,
    currency: 'ج.م',
    maxItems: 2,
    maxScansView: 15,
    features: [
      'حتى رمزي QR نشطين',
      'محادثة فورية مشفرة ومجهولة',
      'التقاط الموقع الجغرافي (GPS)',
      'تنبيهات تليجرام الفورية',
      'قوالب طباعة الملصقات الأساسية'
    ],
    capabilities: { webhookAlerts: false, printStudioPro: false, lostMode: true }
  },
  pro: {
    id: 'pro',
    name: 'الباقة الاحترافية',
    badge: 'الأكثر طلباً',
    priceMonthly: 49,
    priceYearly: 470,
    currency: 'ج.م',
    maxItems: 15,
    maxScansView: 500,
    features: [
      'حتى 15 رمز QR للسيارات والمقتنيات',
      'استوديو الطباعة المتقدم بكل القوالب',
      'وضع الطوارئ والمفقودات الفوري',
      'تنبيهات تليجرام + إشعارات صوتية لحظية',
      'سجل مواقع جغرافية موسّع'
    ],
    capabilities: { webhookAlerts: true, printStudioPro: true, lostMode: true }
  },
  business: {
    id: 'business',
    name: 'باقة الأعمال والأساطيل',
    badge: 'للشركات',
    priceMonthly: 199,
    priceYearly: 1900,
    currency: 'ج.م',
    maxItems: 10000,
    maxScansView: 10000,
    features: [
      'رموز QR غير محدودة للأساطيل والموظفين',
      'جميع مميزات الباقة الاحترافية',
      'طباعة مجمّعة حتى 6 ملصقات بالصفحة',
      'أولوية قصوى ودعم فني مخصص'
    ],
    capabilities: { webhookAlerts: true, printStudioPro: true, lostMode: true }
  }
};

// =============================================================================
// 1. INITIAL SETUP & CONFIG
// =============================================================================

function getProps_() {
  return PropertiesService.getScriptProperties();
}

var ALLOWED_CATEGORIES = ['car', 'laptop', 'bag', 'keys', 'pet', 'other'];

function sanitizeCategory_(cat) {
  var c = String(cat || 'car').toLowerCase().trim();
  return ALLOWED_CATEGORIES.indexOf(c) !== -1 ? c : 'other';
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
    TELEGRAM_BOT_TOKEN: p.getProperty('TELEGRAM_BOT_TOKEN') || '',
    TELEGRAM_BOT_USERNAME: p.getProperty('TELEGRAM_BOT_USERNAME') || '',
    TG_WEBHOOK_SECRET: p.getProperty('TG_WEBHOOK_SECRET') || ''
  };
}

function setupWagedSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var p = getProps_();

  if (!p.getProperty('HMAC_SECRET')) {
    var secret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    p.setProperty('HMAC_SECRET', secret);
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

  Object.keys(SCHEMAS).forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
    }
    var headers = SCHEMAS[name];
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
  });

  // Remove default empty "Sheet1" if safe
  var sheet1 = ss.getSheetByName('Sheet1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 1) {
    ss.deleteSheet(sheet1);
  }

  // Seed single Super Admin
  var cfg = getConfig_();
  var users = readAll_(SHEET_NAMES.USERS);
  var hasSuper = users.some(function (u) { return u.role === 'super_admin'; });
  if (!hasSuper) {
    var existing = users.filter(function (u) { return String(u.email).toLowerCase() === cfg.SUPER_ADMIN_EMAIL; })[0];
    if (existing) {
      updateRow_(SHEET_NAMES.USERS, existing._row, { role: 'super_admin', plan_id: 'business', subscription_status: 'active' });
    } else {
      if (!cfg.SUPER_ADMIN_PASSWORD || cfg.SUPER_ADMIN_PASSWORD.length < 8) {
        throw new Error('Missing SUPER_ADMIN_PASSWORD in Project Settings > Script Properties (min 8 chars). Set it first, then re-run setupWagedSheet.');
      }
      var salt = Utilities.getUuid().replace(/-/g, '');
      insertRow_(SHEET_NAMES.USERS, {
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
        created_at: new Date().toISOString()
      });
    }
  }

  // Ensure hourly subscription expiry trigger
  var triggers = ScriptApp.getProjectTriggers();
  var exists = triggers.some(function (t) { return t.getHandlerFunction() === 'syncExpiredSubscriptions'; });
  if (!exists) {
    ScriptApp.newTrigger('syncExpiredSubscriptions').timeBased().everyHours(1).create();
  }

  Logger.log('Waged Sheet setup completed! Super Admin: ' + cfg.SUPER_ADMIN_EMAIL);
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
      version: '3.0.0',
      timestamp: new Date().toISOString()
    });
  }
  return jsonResponse_({ ok: false, error: 'Use POST requests with JSON payload.' }, 405);
}

function doPost(e) {
  var body = {};
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    body = JSON.parse(raw);
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'Invalid JSON payload' });
  }

  // Direct Telegram Bot Webhook update support (protected by TG_WEBHOOK_SECRET)
  if (body.message && !body.action) {
    var cfg = getConfig_();
    var incomingSecret = (e && e.parameter && e.parameter.tg_secret) ? String(e.parameter.tg_secret) : '';
    if (!cfg.TG_WEBHOOK_SECRET || !safeEquals_(incomingSecret, cfg.TG_WEBHOOK_SECRET)) {
      return jsonResponse_({ ok: false, error: 'Unauthorized webhook', status: 403 });
    }
    handleTelegramUpdate_(body);
    return jsonResponse_({ ok: true });
  }

  var action = String(body.action || '');
  var lock = null;
  var writeActions = {
    auth_signup: true,
    auth_update_profile: true,
    auth_change_password: true,
    auth_link_telegram: true,
    auth_unlink_telegram: true,
    subscription_request: true,
    subscription_downgrade: true,
    items_create: true,
    items_update: true,
    items_delete: true,
    scan_record: true,
    chat_send: true,
    chat_delete: true,
    admin_approve_request: true,
    admin_reject_request: true,
    admin_extend_user: true,
    admin_expire_user: true,
    admin_set_user_plan: true,
    admin_add_admin: true,
    admin_revoke_admin: true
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
    return jsonResponse_({ ok: false, error: err.message || 'حدث خطأ في الخادم', status: code, upgradeRequired: Boolean(err.upgradeRequired) });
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
  throw err;
}

// =============================================================================
// 3. ACTION ROUTER
// =============================================================================

function dispatchAction_(action, body) {
  switch (action) {
    case 'health':
      return { ok: true, status: 'ok', db: 'google_sheets', platform: 'Waged (GAS)', timestamp: new Date().toISOString() };

    // Auth
    case 'auth_signup': return handleSignup_(body);
    case 'auth_login': return handleLogin_(body);
    case 'auth_logout': return handleLogout_(body);
    case 'auth_me': return handleMe_(body);
    case 'auth_update_profile': return handleUpdateProfile_(body);
    case 'auth_change_password': return handleChangePassword_(body);
    case 'auth_link_telegram': return handleLinkTelegram_(body);
    case 'auth_unlink_telegram': return handleUnlinkTelegram_(body);
    case 'auth_test_telegram': return handleTestTelegram_(body);

    // Subscriptions
    case 'plans_list': return { ok: true, plans: getPlansArray_(), paymentConfig: getPaymentConfig_() };
    case 'subscription_me': return handleSubscriptionMe_(body);
    case 'subscription_request': return handleSubscriptionRequest_(body);
    case 'subscription_downgrade': return handleSubscriptionDowngrade_(body);

    // Items
    case 'items_list': return handleItemsList_(body);
    case 'items_create': return handleItemsCreate_(body);
    case 'items_update': return handleItemsUpdate_(body);
    case 'items_delete': return handleItemsDelete_(body);
    case 'items_scans': return handleItemsScans_(body);

    // Public Scan
    case 'scan_info': return handleScanInfo_(body);
    case 'scan_record': return handleScanRecord_(body);

    // Chat
    case 'chat_messages': return handleChatMessages_(body);
    case 'chat_send': return handleChatSend_(body);
    case 'chat_conversations': return handleChatConversations_(body);
    case 'chat_delete': return handleChatDelete_(body);

    // Admin
    case 'admin_overview': return handleAdminOverview_(body);
    case 'admin_requests': return handleAdminRequests_(body);
    case 'admin_approve_request': return handleAdminApproveRequest_(body);
    case 'admin_reject_request': return handleAdminRejectRequest_(body);
    case 'admin_subscriptions': return handleAdminSubscriptions_(body);
    case 'admin_users': return handleAdminUsers_(body);
    case 'admin_extend_user': return handleAdminExtendUser_(body);
    case 'admin_expire_user': return handleAdminExpireUser_(body);
    case 'admin_set_user_plan': return handleAdminSetUserPlan_(body);
    case 'admin_list_admins': return handleAdminListAdmins_(body);
    case 'admin_add_admin': return handleAdminAddAdmin_(body);
    case 'admin_revoke_admin': return handleAdminRevokeAdmin_(body);

    default:
      fail_('المسار غير معروف: ' + action, 404);
  }
}

// =============================================================================
// 4. SECURITY: HASHING, HMAC TOKENS & RATE LIMITING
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
  var sig = bytesToHex_(sigBytes);
  return payloadB64 + '.' + sig;
}

function verifyToken_(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') === -1) return null;
  var parts = token.split('.');
  if (parts.length !== 2) return null;
  var cfg = getConfig_();
  var expectedBytes = Utilities.computeHmacSha256Signature(parts[0], cfg.HMAC_SECRET);
  var expectedSig = bytesToHex_(expectedBytes);
  if (!safeEquals_(parts[1], expectedSig)) return null;
  try {
    var payload = JSON.parse(base64UrlDecode_(parts[0]));
    if (!payload || !payload.id || !payload.exp) return null;
    if (Math.floor(Date.now() / 1000) > Number(payload.exp)) return null;
    var cache = CacheService.getScriptCache();
    // Revoked via auth_logout
    if (cache.get('rev_' + parts[1].slice(0, 32))) return null;
    var props = getProps_();
    // Permanently invalidated via password change or explicit auth_logout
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
    // Permanent revocation in ScriptProperties (never resurrects after 6h CacheService TTL)
    getProps_().setProperty('logout_at_' + payload.id, String(Math.floor(Date.now() / 1000) + 1));
  }
  if (token && token.indexOf('.') !== -1) {
    var sig = token.split('.')[1];
    if (sig) CacheService.getScriptCache().put('rev_' + sig.slice(0, 32), '1', 21600);
  }
  return { ok: true, message: 'تم تسجيل الخروج بنجاح' };
}

function requireAuth_(token) {
  var payload = verifyToken_(token);
  if (!payload) fail_('انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً', 401);
  var user = findById_(SHEET_NAMES.USERS, payload.id);
  if (!user) fail_('المستخدم غير موجود', 401);
  return user;
}

function requireAdmin_(token) {
  var user = requireAuth_(token);
  if (user.role !== 'admin' && user.role !== 'super_admin') {
    fail_('غير مصرح: هذه اللوحة مخصصة لمسؤولي تفعيل الحسابات فقط', 403);
  }
  return user;
}

function requireSuperAdmin_(token) {
  var user = requireAuth_(token);
  if (user.role !== 'super_admin') {
    fail_('غير مصرح: هذه الصلاحية محصورة في الحساب الرئيسي فقط', 403);
  }
  return user;
}

function checkRateLimit_(key, maxHits, windowSec) {
  var cache = CacheService.getScriptCache();
  var safeKey = 'rl_' + key.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 120);
  var cur = Number(cache.get(safeKey) || '0');
  if (cur >= maxHits) {
    fail_('تم تجاوز الحد المسموح من الطلبات، يرجى الانتظار قليلاً والمحاولة مجدداً.', 429);
  }
  cache.put(safeKey, String(cur + 1), windowSec);
}

// =============================================================================
// 5. GOOGLE SHEETS CRUD HELPERS
// =============================================================================

function getSheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    var headers = SCHEMAS[name];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readAll_(sheetName) {
  var sheet = getSheet_(sheetName);
  var lastRow = sheet.getLastRow();
  var headers = SCHEMAS[sheetName];
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var obj = { _row: i + 2 };
    for (var j = 0; j < headers.length; j++) {
      var val = values[i][j];
      if (val instanceof Date) val = val.toISOString();
      obj[headers[j]] = val;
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

// Prevent Google Sheets Formula Injection (CWE-1236)
function sanitizeCell_(val) {
  if (val === undefined || val === null) return '';
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  var s = String(val);
  // Keep valid numeric strings (e.g. negative coordinates or Telegram group IDs) intact
  if (/^-?\d+(\.\d+)?$/.test(s.trim())) return s;
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function insertRow_(sheetName, data) {
  var sheet = getSheet_(sheetName);
  var headers = SCHEMAS[sheetName];
  var id = data.id ? Number(data.id) : nextId_(sheetName);
  data.id = id;
  var rowVals = headers.map(function (h) {
    return sanitizeCell_(data[h]);
  });
  sheet.appendRow(rowVals);
  data._row = sheet.getLastRow();
  return data;
}

function updateRow_(sheetName, rowIndex, patch) {
  var sheet = getSheet_(sheetName);
  var headers = SCHEMAS[sheetName];
  var current = sheet.getRange(rowIndex, 1, 1, headers.length).getValues()[0];
  for (var j = 0; j < headers.length; j++) {
    var key = headers[j];
    if (patch.hasOwnProperty(key)) {
      current[j] = sanitizeCell_(patch[key]);
    }
  }
  sheet.getRange(rowIndex, 1, 1, headers.length).setValues([current]);
}

function deleteRow_(sheetName, rowIndex) {
  getSheet_(sheetName).deleteRow(rowIndex);
}

// Deletes all rows where row[columnName] is in idMap, bottom-to-top to keep row indices stable
function deleteRowsMatching_(sheetName, columnName, idMap) {
  var sheet = getSheet_(sheetName);
  var rows = readAll_(sheetName);
  var toDelete = [];
  for (var i = 0; i < rows.length; i++) {
    if (idMap[String(rows[i][columnName])]) {
      toDelete.push(rows[i]._row);
    }
  }
  toDelete.sort(function (a, b) { return b - a; });
  for (var j = 0; j < toDelete.length; j++) {
    sheet.deleteRow(toDelete[j]);
  }
}

// =============================================================================
// 6. PLANS, EXPIRATION & TIMING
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

function getEffectivePlan_(user) {
  if (!user || !user.plan_id || user.plan_id === 'free') return PLANS.free;
  if (user.subscription_status && user.subscription_status !== 'active') return PLANS.free;
  if (user.subscription_expires_at) {
    var expMs = new Date(user.subscription_expires_at).getTime();
    if (!isNaN(expMs) && expMs <= Date.now()) return PLANS.free;
  }
  return getPlan_(user.plan_id);
}

function getSubscriptionTiming_(user) {
  var planId = (user && user.plan_id) || 'free';
  var assignedPlan = getPlan_(planId);
  if (planId === 'free') {
    return {
      state: 'free',
      isPaid: false,
      isExpired: false,
      isExpiringSoon: false,
      remainingMs: null,
      remainingDays: null,
      remainingHours: null,
      remainingLabel: 'دائم بدون انتهاء',
      assignedPlan: assignedPlan
    };
  }
  var now = Date.now();
  var expMs = user.subscription_expires_at ? new Date(user.subscription_expires_at).getTime() : null;
  var statusExpired = user.subscription_status === 'expired';

  if (statusExpired || (expMs !== null && !isNaN(expMs) && expMs <= now)) {
    var elapsedMs = expMs ? Math.max(0, now - expMs) : 0;
    var elapsedDays = Math.floor(elapsedMs / 86400000);
    var elapsedHours = Math.floor((elapsedMs % 86400000) / 3600000);
    var label = 'انتهى الاشتراك';
    if (expMs) {
      if (elapsedDays >= 1) label = 'منتهي منذ ' + elapsedDays + ' يوم';
      else if (elapsedHours >= 1) label = 'منتهي منذ ' + elapsedHours + ' ساعة';
      else label = 'انتهى للتو';
    }
    return {
      state: 'expired',
      isPaid: true,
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
      state: 'active',
      isPaid: true,
      isExpired: false,
      isExpiringSoon: false,
      remainingMs: null,
      remainingDays: null,
      remainingHours: null,
      remainingLabel: 'مفتوح المدة',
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

  return {
    state: isExpiringSoon ? 'expiring_soon' : 'active',
    isPaid: true,
    isExpired: false,
    isExpiringSoon: isExpiringSoon,
    remainingMs: remainingMs,
    remainingDays: remainingDays,
    remainingHours: remainingHours,
    remainingLabel: remLabel,
    assignedPlan: assignedPlan
  };
}

function syncExpiredSubscriptions() {
  var users = readAll_(SHEET_NAMES.USERS);
  var now = Date.now();
  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    if (u.plan_id !== 'free' && u.subscription_status === 'active' && u.subscription_expires_at) {
      var expMs = new Date(u.subscription_expires_at).getTime();
      if (!isNaN(expMs) && expMs <= now) {
        updateRow_(SHEET_NAMES.USERS, u._row, { subscription_status: 'expired' });
        if (u.telegram_chat_id) {
          var plan = getPlan_(u.plan_id);
          sendTelegramMessage_(
            u.telegram_chat_id,
            '<b>انتهت مدة اشتراكك في منصة واجد</b>\n\nتم إيقاف مزايا <b>' + escapeHtml_(plan.name) + '</b> تلقائياً. يمكنك التجديد عبر إنستا باي من لوحة التحكم.'
          );
        }
      }
    }
  }
}

// =============================================================================
// 7. AUTH HANDLERS
// =============================================================================

function handleSignup_(body) {
  var name = String(body.name || '').trim();
  var email = String(body.email || '').toLowerCase().trim();
  var password = String(body.password || '');
  var phone = String(body.phone || '').trim();

  if (name.length < 2 || name.length > 80) fail_('الاسم يجب أن يكون بين حرفين و80 حرفاً');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail_('صيغة البريد الإلكتروني غير صحيحة');
  if (password.length < 6) fail_('كلمة المرور يجب أن لا تقل عن 6 أحرف');

  checkRateLimit_('signup_' + email, 8, 600);

  var users = readAll_(SHEET_NAMES.USERS);
  if (users.some(function (u) { return String(u.email).toLowerCase() === email; })) {
    fail_('البريد الإلكتروني مسجل بالفعل');
  }

  var salt = Utilities.getUuid().replace(/-/g, '');
  var newUser = insertRow_(SHEET_NAMES.USERS, {
    name: name,
    email: email,
    password_hash: hashPassword_(password, salt),
    salt: salt,
    phone: phone,
    role: 'user',
    plan_id: 'free',
    subscription_status: 'active',
    subscription_expires_at: '',
    telegram_chat_id: '',
    telegram_link_token: Utilities.getUuid().replace(/-/g, ''),
    created_at: new Date().toISOString()
  });

  var token = createToken_(newUser);
  return {
    ok: true,
    message: 'تم إنشاء الحساب بنجاح',
    user: { id: newUser.id, name: newUser.name, email: newUser.email, role: 'user', plan_id: 'free' },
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

  var computed = hashPassword_(password, user.salt);
  if (!safeEquals_(computed, user.password_hash)) fail_('بيانات الدخول غير صحيحة', 401);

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
  var user = requireAuth_(body.token);
  var cfg = getConfig_();
  var botConfigured = Boolean(cfg.TELEGRAM_BOT_TOKEN && cfg.TELEGRAM_BOT_USERNAME);
  var deepLink = botConfigured && user.telegram_link_token
    ? 'https://t.me/' + cfg.TELEGRAM_BOT_USERNAME + '?start=' + user.telegram_link_token
    : null;

  return {
    ok: true,
    user: {
      id: Number(user.id),
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      role: user.role || 'user',
      telegram_chat_id: user.telegram_chat_id || '',
      telegram_link_token: user.telegram_link_token || '',
      plan_id: user.plan_id || 'free',
      subscription_status: user.subscription_status || 'active',
      subscription_expires_at: user.subscription_expires_at || null,
      plan: getEffectivePlan_(user),
      timing: getSubscriptionTiming_(user),
      botConfigured: botConfigured,
      telegramBotUsername: cfg.TELEGRAM_BOT_USERNAME || null,
      telegramDeepLink: deepLink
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
  // Invalidate all previously issued tokens for this user
  getProps_().setProperty('pwd_chg_' + user.id, String(Math.floor(Date.now() / 1000) + 1));
  return { ok: true, message: 'تم تغيير كلمة المرور بنجاح' };
}

function handleLinkTelegram_(body) {
  var user = requireAuth_(body.token);
  var chatId = String(body.chatId || '').trim();
  if (!/^-?\d+$/.test(chatId)) fail_('يرجى إدخال معرف شات رقمي صحيح');
  var taken = readAll_(SHEET_NAMES.USERS).some(function (u) {
    return Number(u.id) !== Number(user.id) && String(u.telegram_chat_id) === chatId;
  });
  if (taken) fail_('معرف تليجرام هذا مرتبط بحساب آخر بالفعل. استخدم الربط التلقائي عبر البوت.');
  updateRow_(SHEET_NAMES.USERS, user._row, { telegram_chat_id: chatId });
  return { ok: true, message: 'تم ربط حساب تليجرام بنجاح', telegram_chat_id: chatId };
}

function handleUnlinkTelegram_(body) {
  var user = requireAuth_(body.token);
  updateRow_(SHEET_NAMES.USERS, user._row, { telegram_chat_id: '' });
  return { ok: true, message: 'تم إلغاء ربط تليجرام بنجاح' };
}

function handleTestTelegram_(body) {
  var user = requireAuth_(body.token);
  if (!user.telegram_chat_id) fail_('حساب تليجرام غير مربوط بعد');
  var res = sendTelegramMessage_(user.telegram_chat_id, '<b>اختبار اتصال ناجح من منصة واجد</b>\nمرحباً ' + escapeHtml_(user.name) + '، التنبيهات تعمل بنجاح.');
  if (res && res.ok) return { ok: true, message: 'تم إرسال رسالة الاختبار إلى تليجرام بنجاح!' };
  if (res && res.simulated) return { ok: true, simulated: true, message: 'تم التحقق من معرفك. (أضف TELEGRAM_BOT_TOKEN في Script Properties لإرسال رسائل حقيقية)' };
  fail_('تعذر إرسال الرسالة، تأكد من بدء محادثة مع البوت');
}

// =============================================================================
// 8. SUBSCRIPTION HANDLERS (INSTAPAY)
// =============================================================================

function handleSubscriptionMe_(body) {
  var user = requireAuth_(body.token);
  var plan = getEffectivePlan_(user);
  var timing = getSubscriptionTiming_(user);
  var itemsCount = readAll_(SHEET_NAMES.ITEMS).filter(function (i) { return Number(i.user_id) === Number(user.id); }).length;

  var requests = readAll_(SHEET_NAMES.REQUESTS)
    .filter(function (r) { return Number(r.user_id) === Number(user.id); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, 10);

  var invoices = readAll_(SHEET_NAMES.LOGS)
    .filter(function (l) { return Number(l.user_id) === Number(user.id); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, 20);

  var pendingRequest = requests.filter(function (r) { return r.status === 'pending'; })[0] || null;

  return {
    ok: true,
    currentPlan: plan,
    assignedPlanId: user.plan_id || 'free',
    subscriptionStatus: user.subscription_status || 'active',
    expiresAt: user.subscription_expires_at || null,
    timing: timing,
    usage: { itemsCount: itemsCount, maxItems: plan.maxItems },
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

  var targetPlan = PLANS[planId];
  if (!targetPlan || targetPlan.id === 'free') fail_('يرجى اختيار باقة مدفوعة صالحة');
  if (cycle !== 'monthly' && cycle !== 'yearly') fail_('دورة الدفع غير صالحة');
  if (senderAccount.length < 4) fail_('يرجى إدخال رقم الهاتف أو حساب إنستا باي المحول منه');

  var existingPending = readAll_(SHEET_NAMES.REQUESTS).some(function (r) {
    return Number(r.user_id) === Number(user.id) && r.status === 'pending';
  });
  if (existingPending) fail_('لديك طلب تفعيل قيد المراجعة بالفعل. سيتم التأكد خلال 24 ساعة.');

  var cfg = getConfig_();
  var amount = cycle === 'yearly' ? targetPlan.priceYearly : targetPlan.priceMonthly;
  var nowIso = new Date().toISOString();

  var reqRow = insertRow_(SHEET_NAMES.REQUESTS, {
    user_id: Number(user.id),
    plan_id: targetPlan.id,
    billing_cycle: cycle,
    amount: amount,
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
    amount: amount,
    currency: 'EGP',
    billing_cycle: cycle,
    status: 'pending',
    reference_code: 'INS-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
    created_at: nowIso
  });

  notifyAdminsPayment_(user.name, targetPlan.name, amount, senderAccount);

  return {
    ok: true,
    message: 'تم إرسال إشعار التحويل على الرقم ' + cfg.INSTAPAY_NUMBER + ' بنجاح. سيتم التأكد وتفعيل باقتك خلال 24 ساعة.',
    request: reqRow
  };
}

function handleSubscriptionDowngrade_(body) {
  var user = requireAuth_(body.token);
  updateRow_(SHEET_NAMES.USERS, user._row, { plan_id: 'free', subscription_status: 'active', subscription_expires_at: '' });
  return { ok: true, message: 'تم التحويل إلى الباقة المجانية بنجاح' };
}

// =============================================================================
// 9. ITEMS HANDLERS
// =============================================================================

function handleItemsList_(body) {
  var user = requireAuth_(body.token);
  var plan = getEffectivePlan_(user);
  var cfg = getConfig_();

  var allItems = readAll_(SHEET_NAMES.ITEMS)
    .filter(function (i) { return Number(i.user_id) === Number(user.id); })
    .sort(function (a, b) { return Number(a.id) - Number(b.id); });

  var scans = readAll_(SHEET_NAMES.SCANS);
  var chats = readAll_(SHEET_NAMES.CHATS);

  var enriched = allItems.map(function (item, idx) {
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
      lockedByExpiration: idx >= plan.maxItems,
      scanUrl: cfg.APP_URL + '/scan.html?code=' + encodeURIComponent(item.public_code),
      created_at: item.created_at
    };
  });

  return { ok: true, items: enriched.reverse() };
}

function handleItemsCreate_(body) {
  var user = requireAuth_(body.token);
  var name = String(body.name || '').trim();
  if (!name) fail_('يرجى إدخال اسم الغرض');

  var plan = getEffectivePlan_(user);
  var currentCount = readAll_(SHEET_NAMES.ITEMS).filter(function (i) { return Number(i.user_id) === Number(user.id); }).length;
  if (currentCount >= plan.maxItems) {
    fail_(
      user.subscription_status === 'expired'
        ? 'انتهت مدة اشتراكك وتم تقييد الحد إلى ' + plan.maxItems + ' رموز. جدّد اشتراكك لإضافة المزيد.'
        : 'لقد وصلت للحد الأقصى لباقتك الحالية (' + plan.maxItems + ' رموز QR). قم بالترقية لإضافة المزيد.',
      403,
      { upgradeRequired: true }
    );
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
    created_at: new Date().toISOString()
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
  if (!item || Number(item.user_id) !== Number(user.id)) fail_('الغرض غير موجود', 404);

  var status = body.status || item.status;
  if (['active', 'lost', 'disabled'].indexOf(status) === -1) fail_('حالة الغرض غير صالحة');

  updateRow_(SHEET_NAMES.ITEMS, item._row, {
    name: body.name ? String(body.name).trim().slice(0, 100) : item.name,
    category: body.category !== undefined ? sanitizeCategory_(body.category) : item.category,
    custom_message: body.custom_message !== undefined ? String(body.custom_message).trim().slice(0, 500) : item.custom_message,
    status: status,
    require_location: body.require_location !== undefined ? (body.require_location ? 1 : 0) : item.require_location
  });
  return { ok: true, message: 'تم تحديث البيانات بنجاح' };
}

function handleItemsDelete_(body) {
  var user = requireAuth_(body.token);
  var item = findById_(SHEET_NAMES.ITEMS, body.id);
  if (!item || Number(item.user_id) !== Number(user.id)) fail_('الغرض غير موجود', 404);

  // Cascade-delete orphaned Scans, Chats, and Messages
  var itemMap = {};
  itemMap[String(item.id)] = true;

  var chats = readAll_(SHEET_NAMES.CHATS);
  var chatMap = {};
  for (var i = 0; i < chats.length; i++) {
    if (String(chats[i].item_id) === String(item.id)) {
      chatMap[String(chats[i].id)] = true;
    }
  }
  if (Object.keys(chatMap).length) {
    deleteRowsMatching_(SHEET_NAMES.MESSAGES, 'chat_id', chatMap);
    deleteRowsMatching_(SHEET_NAMES.CHATS, 'item_id', itemMap);
  }
  deleteRowsMatching_(SHEET_NAMES.SCANS, 'item_id', itemMap);
  deleteRow_(SHEET_NAMES.ITEMS, item._row);
  return { ok: true, message: 'تم حذف رمز الـ QR بنجاح' };
}

function handleItemsScans_(body) {
  var user = requireAuth_(body.token);
  var item = findById_(SHEET_NAMES.ITEMS, body.id);
  if (!item || Number(item.user_id) !== Number(user.id)) fail_('الغرض غير موجود', 404);
  var plan = getEffectivePlan_(user);

  var scans = readAll_(SHEET_NAMES.SCANS)
    .filter(function (s) { return Number(s.item_id) === Number(item.id); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, plan.maxScansView);

  return { ok: true, item: item, scans: scans };
}

// =============================================================================
// 10. PUBLIC SCAN (ZERO-PII + ANTI-SCRAPING)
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

function isItemLocked_(item) {
  var owner = findById_(SHEET_NAMES.USERS, item.user_id);
  if (!owner) return true;
  var plan = getEffectivePlan_(owner);
  var ownerItems = readAll_(SHEET_NAMES.ITEMS)
    .filter(function (i) { return Number(i.user_id) === Number(owner.id); })
    .sort(function (a, b) { return Number(a.id) - Number(b.id); });
  var rank = 0;
  for (var i = 0; i < ownerItems.length; i++) {
    if (Number(ownerItems[i].id) === Number(item.id)) {
      rank = i;
      break;
    }
  }
  return rank >= plan.maxItems;
}

function handleScanInfo_(body) {
  var code = String(body.code || '').trim();
  checkRateLimit_('scan_info_' + code, 40, 60);

  var cache = CacheService.getScriptCache();
  if (cache.get('miss_' + code)) fail_('رمز الـ QR غير صالح أو تم حذفه', 404);

  var item = findItemByCode_(code);
  if (!item) {
    cache.put('miss_' + code, '1', 120);
    fail_('رمز الـ QR غير صالح أو تم حذفه', 404);
  }
  if (item.status === 'disabled') fail_('تم تعطيل هذا الرمز مؤقتاً بواسطة المالك', 403);
  if (isItemLocked_(item)) fail_('تم إيقاف هذا الرمز مؤقتاً لحين تجديد اشتراك المالك', 403);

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
  if (!item) fail_('الرمز غير موجود', 404);
  if (item.status === 'disabled') fail_('تم تعطيل هذا الرمز بواسطة المالك', 403);
  if (isItemLocked_(item)) fail_('تم إيقاف هذا الرمز مؤقتاً لحين تجديد اشتراك المالك', 403);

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
  var chatUrl = cfg.APP_URL + '/dashboard.html?openChat=' + chat.id;
  notifyOwnerScan_(item.user_id, item.name, lat, lng, chatUrl);

  return { ok: true, success: true, sessionId: sessionId, chatId: Number(chat.id), itemName: item.name };
}

// =============================================================================
// 11. CHAT HANDLERS (POLLING-READY)
// =============================================================================

function verifyChatAccess_(token, chatId, sessionId) {
  var chat = findById_(SHEET_NAMES.CHATS, chatId);
  if (!chat) return null;
  var item = findById_(SHEET_NAMES.ITEMS, chat.item_id);
  if (!item) return null;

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
    notifyOwnerMessage_(access.item.user_id, access.item.name, text, cfg.APP_URL + '/dashboard.html?openChat=' + access.chat.id);
  } else {
    updateRow_(SHEET_NAMES.CHATS, access.chat._row, { updated_at: nowIso, unread_owner: 0 });
  }

  return { ok: true, success: true, message: saved };
}

function handleChatConversations_(body) {
  var user = requireAuth_(body.token);
  var myItems = readAll_(SHEET_NAMES.ITEMS).filter(function (i) { return Number(i.user_id) === Number(user.id); });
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

  // Cascade-delete orphaned Messages
  var chatMap = {};
  chatMap[String(chat.id)] = true;
  deleteRowsMatching_(SHEET_NAMES.MESSAGES, 'chat_id', chatMap);
  deleteRow_(SHEET_NAMES.CHATS, chat._row);
  return { ok: true, success: true, message: 'تم حذف المحادثة بنجاح' };
}

// =============================================================================
// 12. ADMIN & SUPER ADMIN HANDLERS
// =============================================================================

function handleAdminOverview_(body) {
  var admin = requireAdmin_(body.token);

  var users = readAll_(SHEET_NAMES.USERS);
  var reqs = readAll_(SHEET_NAMES.REQUESTS);

  var pending = reqs.filter(function (r) { return r.status === 'pending'; }).length;
  var approved = reqs.filter(function (r) { return r.status === 'approved'; }).length;
  var activePaid = 0, expiringSoon = 0, expired = 0;

  users.forEach(function (u) {
    var t = getSubscriptionTiming_(u);
    if (t.state === 'active') activePaid++;
    else if (t.state === 'expiring_soon') { activePaid++; expiringSoon++; }
    else if (t.state === 'expired') expired++;
  });

  return {
    ok: true,
    admin: {
      id: Number(admin.id),
      name: admin.name,
      email: admin.email,
      role: admin.role,
      isSuperAdmin: admin.role === 'super_admin'
    },
    stats: {
      pendingRequests: pending,
      approvedRequests: approved,
      totalUsers: users.length,
      activePaidUsers: activePaid,
      expiringSoonUsers: expiringSoon,
      expiredUsers: expired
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

  if (user.telegram_chat_id) {
    sendTelegramMessage_(user.telegram_chat_id, '<b>تم تفعيل اشتراكك في منصة واجد بنجاح</b>\n\nالباقة: <b>' + escapeHtml_(plan.name) + '</b>');
  }

  return { ok: true, success: true, message: 'تم تأكيد التحويل وتفعيل ' + plan.name + ' للمستخدم بنجاح' };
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
    return {
      id: Number(u.id),
      name: u.name,
      email: u.email,
      phone: u.phone || '',
      role: u.role || 'user',
      plan_id: u.plan_id || 'free',
      subscription_status: u.subscription_status || 'active',
      subscription_expires_at: u.subscription_expires_at || null,
      items_count: items.filter(function (i) { return Number(i.user_id) === Number(u.id); }).length,
      timing: getSubscriptionTiming_(u)
    };
  });

  if (['active', 'expiring_soon', 'expired', 'free'].indexOf(filter) !== -1) {
    subs = subs.filter(function (s) { return s.timing.state === filter; });
  }

  var weight = { expired: 0, expiring_soon: 1, active: 2, free: 3 };
  subs.sort(function (a, b) {
    return (weight[a.timing.state] || 9) - (weight[b.timing.state] || 9);
  });

  return { ok: true, subscriptions: subs };
}

function handleAdminUsers_(body) {
  var res = handleAdminSubscriptions_({ token: body.token, filter: 'all', q: body.q || '' });
  return { ok: true, users: res.subscriptions };
}

function handleAdminExtendUser_(body) {
  requireAdmin_(body.token);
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
  var baseMs = (user.subscription_status === 'active' && !isNaN(curExp) && curExp > now) ? curExp : now;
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

  return { ok: true, success: true, message: 'تم تمديد باقة (' + plan.name + ') بمقدار ' + days + ' يوماً', expiresAt: newExpiresAt };
}

function handleAdminExpireUser_(body) {
  requireAdmin_(body.token);
  var user = findById_(SHEET_NAMES.USERS, body.id);
  if (!user) fail_('المستخدم غير موجود', 404);
  if (user.plan_id === 'free') fail_('المستخدم على الباقة المجانية بالفعل');
  updateRow_(SHEET_NAMES.USERS, user._row, {
    subscription_status: 'expired',
    subscription_expires_at: new Date().toISOString()
  });
  return { ok: true, success: true, message: 'تم قفل وإغلاق اشتراك (' + user.name + ') بنجاح' };
}

function handleAdminSetUserPlan_(body) {
  requireAdmin_(body.token);
  var user = findById_(SHEET_NAMES.USERS, body.id);
  if (!user) fail_('المستخدم غير موجود', 404);
  var plan = PLANS[body.planId];
  if (!plan) fail_('الباقة غير صالحة');
  var days = Number(body.days || 30);
  if (plan.id !== 'free' && (isNaN(days) || days < 1 || days > 3650)) fail_('عدد الأيام غير صالح (1 إلى 3650)');
  var exp = plan.id === 'free' ? '' : new Date(Date.now() + days * 86400000).toISOString();
  updateRow_(SHEET_NAMES.USERS, user._row, { plan_id: plan.id, subscription_status: 'active', subscription_expires_at: exp });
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
  requireSuperAdmin_(body.token);
  var email = String(body.email || '').toLowerCase().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail_('يرجى إدخال بريد إلكتروني صحيح');

  var users = readAll_(SHEET_NAMES.USERS);
  var existing = users.filter(function (u) { return String(u.email).toLowerCase() === email; })[0];
  if (existing) {
    if (existing.role === 'super_admin') fail_('هذا الحساب هو المسؤول الرئيسي بالفعل');
    if (existing.role === 'admin') fail_('هذا الحساب مضاف كمسؤول بالفعل');
    updateRow_(SHEET_NAMES.USERS, existing._row, { role: 'admin' });
    return { ok: true, success: true, message: 'تمت ترقية الحساب (' + email + ') إلى مسؤول تفعيل بنجاح' };
  }

  var name = String(body.name || '').trim();
  var password = String(body.password || '');
  if (name.length < 2) fail_('هذا البريد غير مسجل؛ يرجى إدخال الاسم وكلمة المرور');
  if (password.length < 6) fail_('كلمة المرور يجب أن لا تقل عن 6 أحرف');

  var salt = Utilities.getUuid().replace(/-/g, '');
  insertRow_(SHEET_NAMES.USERS, {
    name: name,
    email: email,
    password_hash: hashPassword_(password, salt),
    salt: salt,
    phone: '',
    role: 'admin',
    plan_id: 'free',
    subscription_status: 'active',
    subscription_expires_at: '',
    telegram_chat_id: '',
    telegram_link_token: Utilities.getUuid().replace(/-/g, ''),
    created_at: new Date().toISOString()
  });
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
  return { ok: true, success: true, message: 'تمت إزالة صلاحية المسؤول بنجاح' };
}

// =============================================================================
// 13. TELEGRAM HELPERS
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

function handleTelegramUpdate_(update) {
  var msg = update && update.message;
  if (!msg || !msg.text || !msg.chat) return;
  var text = String(msg.text).trim();
  var chatId = String(msg.chat.id);
  if (text.indexOf('/start') === 0) {
    var parts = text.split(/\s+/);
    var token = parts[1];
    if (!token) {
      sendTelegramMessage_(chatId, 'أهلاً بك في بوت <b>منصة واجد</b>!\nمعرفك الرقمي للربط اليدوي:\n<code>' + chatId + '</code>');
      return;
    }
    var users = readAll_(SHEET_NAMES.USERS);
    var user = users.filter(function (u) { return String(u.telegram_link_token) === token; })[0];
    if (!user) {
      sendTelegramMessage_(chatId, 'رمز الربط غير صالح أو منتهي.');
      return;
    }
    var taken = users.some(function (u) {
      return Number(u.id) !== Number(user.id) && String(u.telegram_chat_id) === chatId;
    });
    if (taken) {
      sendTelegramMessage_(chatId, 'معرف تليجرام هذا مرتبط بحساب آخر بالفعل.');
      return;
    }
    // Rotate telegram_link_token so each deep-link token is strictly one-time use
    updateRow_(SHEET_NAMES.USERS, user._row, {
      telegram_chat_id: chatId,
      telegram_link_token: Utilities.getUuid().replace(/-/g, '')
    });
    sendTelegramMessage_(chatId, 'تم ربط حسابك بنجاح يا <b>' + escapeHtml_(user.name) + '</b>!');
  }
}

function notifyOwnerScan_(userId, itemName, lat, lng, chatUrl) {
  var owner = findById_(SHEET_NAMES.USERS, userId);
  if (!owner || !owner.telegram_chat_id) return;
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

function notifyOwnerMessage_(userId, itemName, snippet, chatUrl) {
  var owner = findById_(SHEET_NAMES.USERS, userId);
  if (!owner || !owner.telegram_chat_id) return;
  sendTelegramMessage_(owner.telegram_chat_id,
    '<b>رسالة جديدة — منصة واجد</b>\n<b>الغرض:</b> ' + escapeHtml_(itemName) +
    '\n<i>"' + escapeHtml_(String(snippet).slice(0, 250)) + '"</i>' +
    '\n<a href="' + chatUrl + '">الرد المباشر</a>'
  );
}

function notifyAdminsPayment_(userName, planName, amount, senderAccount) {
  var cfg = getConfig_();
  var admins = readAll_(SHEET_NAMES.USERS).filter(function (u) {
    return (u.role === 'super_admin' || u.role === 'admin') && u.telegram_chat_id;
  });
  var msg = '<b>طلب تفعيل اشتراك جديد (إنستا باي)</b>\n' +
    '<b>المستخدم:</b> ' + escapeHtml_(userName) + '\n' +
    '<b>الباقة:</b> ' + escapeHtml_(planName) + '\n' +
    '<b>المبلغ:</b> ' + amount + ' ج.م\n' +
    '<b>حساب المحول:</b> <code>' + escapeHtml_(senderAccount) + '</code>\n' +
    '<a href="' + cfg.APP_URL + '/admin.html">فتح لوحة التفعيل</a>';
  admins.forEach(function (a) { sendTelegramMessage_(a.telegram_chat_id, msg); });
}
