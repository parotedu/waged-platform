let currentAdmin = null;
let currentFilter = 'pending';
let currentSubFilter = 'all';
let activeAdminTab = 'requests';
let adminPollTimer = null;
let searchTimer = null;
let subSearchTimer = null;

// In-memory caches so button clicks look up records by numeric ID only (zero inline JS strings / zero Stored XSS)
let cachedRequests = [];
let cachedSubscriptions = [];
let cachedUsers = [];
let cachedAdmins = [];
let cachedReferrals = [];
let cachedDetailItems = [];

const PLAN_LABELS = {
  free: 'المجانية',
  pro: 'الاحترافية (Pro)',
  business: 'الأعمال (Business)'
};

const OVERRIDE_KEYS = [
  'telegramAlerts',
  'printStudioPro',
  'lostMode',
  'batchPrint',
  'unlimitedPrints',
  'forceQrPause',
  'referralEnabled'
];

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-admin-action]');
  if (!btn) return;
  const action = btn.dataset.adminAction;
  const id = Number(btn.dataset.id);

  if (action === 'approve-req' || action === 'reject-req') {
    const req = cachedRequests.find(r => Number(r.id) === id);
    if (!req) return;
    openReviewModal(req.id, action === 'approve-req' ? 'approve' : 'reject', req.user_name, PLAN_LABELS[req.plan_id] || req.plan_id);
  } else if (action === 'quick-extend') {
    const sub = cachedSubscriptions.find(s => Number(s.id) === id);
    if (!sub) return;
    quickExtendUser(sub.id, 30, sub.plan_id);
  } else if (action === 'open-extend') {
    const sub = cachedSubscriptions.find(s => Number(s.id) === id);
    if (!sub) return;
    openExtendModal(sub.id, sub.name, sub.plan_id, (sub.timing && sub.timing.remainingLabel) || '');
  } else if (action === 'expire-now') {
    const sub = cachedSubscriptions.find(s => Number(s.id) === id);
    if (!sub) return;
    expireUserNow(sub.id, sub.name);
  } else if (action === 'edit-plan') {
    const u = cachedUsers.find(x => Number(x.id) === id);
    if (!u) return;
    openManualPlanModal(u.id, u.name, u.plan_id || 'free');
  } else if (action === 'open-controls') {
    openUserControlsModal(id);
  } else if (action === 'toggle-item') {
    const op = btn.dataset.op;
    const item = cachedDetailItems.find(x => Number(x.id) === id);
    if (!item || !op) return;
    handleAdminToggleItem(item.id, op);
  } else if (action === 'toggle-ref') {
    const ref = cachedReferrals.find(x => Number(x.id) === id);
    if (!ref) return;
    toggleReferralActive(ref.id, !ref.active);
  } else if (action === 'revoke-admin') {
    const a = cachedAdmins.find(x => Number(x.id) === id);
    if (!a) return;
    revokeAdmin(a.id, a.email);
  }
});

function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

document.addEventListener('DOMContentLoaded', () => {
  if (!window.isApiConfigured()) {
    showLoginGate('لم يتم ضبط رابط Google Apps Script بعد. أضف رابط /exec في ملف docs/js/config.js');
    return;
  }
  initAdminConsole();
});

async function initAdminConsole() {
  if (!window.getWagedToken()) {
    showLoginGate();
    return;
  }

  try {
    const data = await window.wagedApi('admin_overview');
    currentAdmin = data.admin;

    document.getElementById('adminLoginGate').style.display = 'none';
    document.getElementById('adminConsoleBody').style.display = 'block';
    document.getElementById('adminLogoutBtn').style.display = 'inline-flex';

    document.getElementById('adminRoleBadge').textContent = currentAdmin.isSuperAdmin ? 'الحساب الرئيسي' : 'مسؤول تفعيل';
    document.getElementById('adminWelcomeSub').textContent = `مرحباً ${currentAdmin.name} (${currentAdmin.email})`;

    const adminsTabBtn = document.getElementById('tabAdminsBtn');
    if (adminsTabBtn) {
      adminsTabBtn.style.display = currentAdmin.isSuperAdmin ? 'inline-flex' : 'none';
    }

    updateStats(data.stats);
    await loadRequests('pending');
    startAdminPolling();
    refreshIcons();
  } catch (err) {
    console.error(err);
    if (err.status === 401) {
      window.setWagedToken('');
      showLoginGate();
    } else if (err.status === 403) {
      showLoginGate('هذا الحساب لا يملك صلاحية الدخول للوحة تفعيل الحسابات. سجّل دخولك بالحساب الرئيسي أو حساب مسؤول معتمد.');
    } else {
      showLoginGate(err.message || 'تعذر الاتصال بالخادم');
    }
  }
}

function showLoginGate(errorMsg = '') {
  stopAdminPolling();
  document.getElementById('adminConsoleBody').style.display = 'none';
  document.getElementById('adminLoginGate').style.display = 'block';
  document.getElementById('adminLogoutBtn').style.display = 'none';
  const errEl = document.getElementById('adminGateError');
  if (errorMsg) {
    errEl.textContent = errorMsg;
    errEl.style.display = 'block';
  } else {
    errEl.style.display = 'none';
  }
  refreshIcons();
}

async function handleAdminLogin(e) {
  e.preventDefault();
  const btn = document.getElementById('adminLoginSubmitBtn');
  const errEl = document.getElementById('adminGateError');
  errEl.style.display = 'none';
  btn.disabled = true;
  btn.textContent = 'جاري التحقق...';

  try {
    const email = document.getElementById('adminEmailInput').value.trim();
    const password = document.getElementById('adminPassInput').value;

    const data = await window.wagedApi('auth_login', { email, password });
    window.setWagedToken(data.token || '');
    await initAdminConsole();
  } catch (err) {
    errEl.textContent = err.message || 'بيانات الدخول غير صحيحة';
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'دخول لوحة التفعيل';
  }
}

async function handleAdminLogout() {
  stopAdminPolling();
  try {
    if (window.getWagedToken()) {
      await window.wagedApi('auth_logout');
    }
  } catch (e) {}
  window.setWagedToken('');
  window.location.reload();
}

function startAdminPolling() {
  stopAdminPolling();
  adminPollTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (activeAdminTab === 'requests') {
      refreshOverview();
      loadRequests(currentFilter, true);
    }
  }, 15000);
}

function stopAdminPolling() {
  if (adminPollTimer) { clearInterval(adminPollTimer); adminPollTimer = null; }
}

async function refreshOverview() {
  try {
    const data = await window.wagedApi('admin_overview');
    if (data.stats) updateStats(data.stats);
  } catch (e) {}
}

function updateStats(stats) {
  document.getElementById('statPending').textContent = stats.pendingRequests;
  document.getElementById('pendingCountTab').textContent = stats.pendingRequests;
  document.getElementById('statPaidUsers').textContent = stats.activePaidUsers;
  const trialEl = document.getElementById('statTrialUsers');
  if (trialEl) trialEl.textContent = stats.activeTrialUsers || 0;
  document.getElementById('statExpiringSoon').textContent = stats.expiringSoonUsers || 0;
  document.getElementById('statExpired').textContent = stats.expiredUsers || 0;
  document.getElementById('expiredCountTab').textContent = stats.expiredUsers || 0;
  const refEl = document.getElementById('statRewardedRefs');
  if (refEl) refEl.textContent = stats.rewardedReferrals || 0;
  document.getElementById('statTotalUsers').textContent = stats.totalUsers;
}

function showAdminTab(tab) {
  activeAdminTab = tab;
  const map = {
    requests: ['requestsSection', 'tabReqBtn'],
    subscriptions: ['subscriptionsSection', 'tabSubsBtn'],
    users: ['usersSection', 'tabUsersBtn'],
    referrals: ['referralsSection', 'tabRefsBtn'],
    admins: ['adminsSection', 'tabAdminsBtn']
  };
  Object.entries(map).forEach(([key, [secId, btnId]]) => {
    const sec = document.getElementById(secId);
    const btn = document.getElementById(btnId);
    if (sec) sec.style.display = key === tab ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', key === tab);
  });

  if (tab === 'requests') loadRequests(currentFilter);
  else if (tab === 'subscriptions') loadSubscriptions(currentSubFilter);
  else if (tab === 'users') loadUsers();
  else if (tab === 'referrals') loadReferralsAdmin();
  else if (tab === 'admins') loadAdmins();
}

// ============================================================
// InstaPay Requests
// ============================================================

async function loadRequests(status = 'pending', silent = false) {
  currentFilter = status;
  ['Pending', 'Approved', 'Rejected', 'All'].forEach(name => {
    const btn = document.getElementById(`filter${name}`);
    if (btn) {
      btn.className = name.toLowerCase() === status ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm';
    }
  });

  const list = document.getElementById('requestsList');
  if (!silent) {
    list.innerHTML = '<div class="card" style="text-align: center; color: var(--text-muted);">جاري التحميل...</div>';
  }

  try {
    const data = await window.wagedApi('admin_requests', { status });
    const requests = data.requests || [];
    cachedRequests = requests;

    if (!requests.length) {
      list.innerHTML = '<div class="card" style="text-align: center; color: var(--text-muted); padding: 36px;">لا توجد طلبات في هذا التصنيف.</div>';
      return;
    }

    const statusBadge = {
      pending: '<span class="badge badge-warning">قيد المراجعة</span>',
      approved: '<span class="badge badge-success">تم التفعيل</span>',
      rejected: '<span class="badge badge-danger">مرفوض</span>'
    };

    list.innerHTML = requests.map(r => {
      const hasDisc = Number(r.discount_percent || 0) > 0 && r.referral_code;
      return `
        <div class="card" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px;">
          <div style="flex: 1; min-width: 260px;">
            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px; flex-wrap: wrap;">
              <strong style="font-size: 16px;">${escapeHtml(r.user_name)}</strong>
              <span class="badge badge-primary">${escapeHtml(PLAN_LABELS[r.plan_id] || r.plan_id)} (${r.billing_cycle === 'yearly' ? 'سنوي' : 'شهري'})</span>
              ${statusBadge[r.status] || ''}
              ${hasDisc ? `<span class="badge badge-success">كود ${escapeHtml(r.referral_code)} (-${escapeHtml(r.discount_percent)}%)</span>` : ''}
            </div>
            <div style="font-size: 13px; color: var(--text-secondary); display: flex; gap: 14px; flex-wrap: wrap;">
              <span>البريد: <span class="mono">${escapeHtml(r.user_email)}</span></span>
              <span>المبلغ: <strong>${escapeHtml(r.amount)} ${escapeHtml(r.currency)}</strong>${hasDisc ? ` <small style="text-decoration: line-through; color: var(--text-muted);">${escapeHtml(r.original_amount)}</small>` : ''}</span>
              <span>حساب/رقم المحول: <strong class="mono">${escapeHtml(r.sender_account)}</strong></span>
            </div>
            ${r.reference_note ? `<div style="font-size: 12.5px; color: var(--text-muted); margin-top: 4px;">ملاحظة المستخدم: ${escapeHtml(r.reference_note)}</div>` : ''}
            ${r.admin_note ? `<div style="font-size: 12.5px; color: var(--text-muted); margin-top: 4px;">ملاحظة الإدارة: ${escapeHtml(r.admin_note)} ${r.reviewer_name ? `(${escapeHtml(r.reviewer_name)})` : ''}</div>` : ''}
            <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 6px;">${new Date(r.created_at).toLocaleString('ar-EG')}</div>
          </div>

          <div style="display: flex; gap: 8px; align-items: center;">
            ${r.status === 'pending' ? `
              <button type="button" class="btn btn-primary btn-sm" data-admin-action="approve-req" data-id="${Number(r.id)}">
                <i data-lucide="check-circle-2"></i>
                <span>تفعيل الاشتراك</span>
              </button>
              <button type="button" class="btn btn-outline btn-sm" style="color: var(--danger);" data-admin-action="reject-req" data-id="${Number(r.id)}">
                <i data-lucide="x"></i>
                <span>رفض</span>
              </button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
    refreshIcons(list);
  } catch (err) {
    if (!silent) list.innerHTML = '<div class="card" style="color: var(--danger);">فشل تحميل الطلبات</div>';
  }
}

// ============================================================
// Subscriptions Tracking, Countdown, Extension, Lock & Controls
// ============================================================

function debouncedSubSearch() {
  clearTimeout(subSearchTimer);
  subSearchTimer = setTimeout(() => loadSubscriptions(currentSubFilter), 250);
}

async function loadSubscriptions(filter = 'all') {
  currentSubFilter = filter;
  const filterBtnMap = {
    all: 'subFilterAll',
    active: 'subFilterActive',
    trial: 'subFilterTrial',
    expiring_soon: 'subFilterExpiring',
    expired: 'subFilterExpired',
    free: 'subFilterFree'
  };
  Object.entries(filterBtnMap).forEach(([k, id]) => {
    const btn = document.getElementById(id);
    if (btn) btn.className = k === filter ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm';
  });

  const q = document.getElementById('subSearchInput').value.trim();
  const list = document.getElementById('subscriptionsList');
  list.innerHTML = '<div class="card" style="text-align: center; color: var(--text-muted);">جاري التحميل...</div>';

  try {
    const data = await window.wagedApi('admin_subscriptions', { filter, q });
    const subs = data.subscriptions || [];
    cachedSubscriptions = subs;

    if (!subs.length) {
      list.innerHTML = '<div class="card" style="text-align: center; color: var(--text-muted); padding: 36px;">لا توجد اشتراكات مطابقة.</div>';
      return;
    }

    const stateBadges = {
      active: '<span class="badge badge-success">اشتراك نشط</span>',
      trial: '<span class="badge badge-primary">فترة تجريبية</span>',
      expiring_soon: '<span class="badge badge-warning">ينتهي قريباً</span>',
      expired: '<span class="badge badge-danger">منتهي ومقفول</span>',
      free: '<span class="badge badge-neutral">مجاني</span>'
    };

    list.innerHTML = subs.map(s => {
      const t = s.timing || {};
      const expDateText = s.subscription_expires_at
        ? new Date(s.subscription_expires_at).toLocaleString('ar-EG')
        : '—';
      const suspendedBadge = s.account_status === 'suspended' ? '<span class="badge badge-danger">حساب موقوف</span>' : '';
      const hasOv = s.entitlements && s.entitlements.overrides && Object.keys(s.entitlements.overrides).length > 0;

      return `
        <div class="card" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 14px; padding: 18px 20px;">
          <div style="flex: 1; min-width: 260px;">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
              <strong style="font-size: 15.5px;">${escapeHtml(s.name)}</strong>
              <span class="badge badge-primary">${escapeHtml(PLAN_LABELS[s.plan_id] || s.plan_id)}</span>
              ${stateBadges[t.state] || ''}
              ${suspendedBadge}
              ${hasOv ? '<span class="badge badge-warning">تحكم مخصص</span>' : ''}
            </div>
            <div style="font-size: 13px; color: var(--text-secondary); display: flex; gap: 14px; flex-wrap: wrap;">
              <span>البريد: <span class="mono">${escapeHtml(s.email)}</span></span>
              ${s.phone ? `<span>الهاتف: <span class="mono">${escapeHtml(s.phone)}</span></span>` : ''}
              <span>رموز QR: <strong>${Number(s.items_count) || 0}</strong>${Number(s.deleted_items_count) > 0 ? ` (${Number(s.deleted_items_count)} محذوف)` : ''}</span>
              <span>طبعات: <strong>${Number(s.print_count) || 0}</strong>${Number(s.extra_prints) > 0 ? ` (+${Number(s.extra_prints)})` : ''}</span>
            </div>
            <div style="font-size: 12.5px; margin-top: 6px; display: flex; gap: 14px; flex-wrap: wrap; color: ${t.isExpired ? 'var(--danger)' : (t.isExpiringSoon ? 'var(--warning)' : 'var(--text-muted)')};">
              <span style="display: inline-flex; align-items: center; gap: 5px; font-weight: 600;">
                <i data-lucide="clock" style="width: 13px; height: 13px;"></i>
                <span>${escapeHtml(t.remainingLabel || '')}</span>
              </span>
              ${s.subscription_expires_at ? `<span>تاريخ الانتهاء: ${escapeHtml(expDateText)}</span>` : ''}
            </div>
          </div>

          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
            <button type="button" class="btn btn-soft btn-sm" data-admin-action="open-controls" data-id="${Number(s.id)}">
              <i data-lucide="sliders-horizontal"></i>
              <span>تحكم بالحساب</span>
            </button>
            <button type="button" class="btn btn-primary btn-sm" data-admin-action="quick-extend" data-id="${Number(s.id)}">
              <i data-lucide="plus"></i>
              <span>+30 يوم</span>
            </button>
            <button type="button" class="btn btn-outline btn-sm" data-admin-action="open-extend" data-id="${Number(s.id)}">
              <i data-lucide="pencil"></i>
              <span>تمديد مخصص</span>
            </button>
            ${(t.isPaid || t.isTrial) && !t.isExpired ? `
              <button type="button" class="btn btn-outline btn-sm" style="color: var(--danger);" data-admin-action="expire-now" data-id="${Number(s.id)}">
                <i data-lucide="lock"></i>
                <span>قفل الآن</span>
              </button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
    refreshIcons(list);
  } catch (err) {
    list.innerHTML = '<div class="card" style="color: var(--danger);">فشل تحميل الاشتراكات</div>';
  }
}

async function quickExtendUser(userId, days, currentPlanId) {
  const planId = (currentPlanId && currentPlanId !== 'free') ? currentPlanId : 'pro';
  try {
    const data = await window.wagedApi('admin_extend_user', { id: Number(userId), days, planId });
    showToast(data.message, 'success');
    await Promise.all([refreshOverview(), loadSubscriptions(currentSubFilter)]);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openExtendModal(id, name, currentPlanId, remainingLabel) {
  document.getElementById('extendUserId').value = id;
  document.getElementById('extendModalTitle').textContent = `تمديد اشتراك: ${name}`;
  document.getElementById('extendUserSubInfo').textContent = `الحالة الحالية: ${remainingLabel}`;
  document.getElementById('extendPlanSelect').value = (currentPlanId && currentPlanId !== 'free') ? currentPlanId : 'pro';
  document.getElementById('extendDaysInput').value = 30;
  document.getElementById('extendModal').classList.add('active');
}

function closeExtendModal() {
  document.getElementById('extendModal').classList.remove('active');
}

function setExtendDays(d) {
  document.getElementById('extendDaysInput').value = d;
}

async function submitExtendSubscription(e) {
  e.preventDefault();
  const id = Number(document.getElementById('extendUserId').value);
  const planId = document.getElementById('extendPlanSelect').value;
  const days = Number(document.getElementById('extendDaysInput').value);

  try {
    const data = await window.wagedApi('admin_extend_user', { id, planId, days });
    closeExtendModal();
    showToast(data.message, 'success');
    await Promise.all([refreshOverview(), loadSubscriptions(currentSubFilter)]);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function expireUserNow(userId, name) {
  try {
    await window.wagedApi('admin_expire_user', { id: Number(userId) });
    showToast(`تم قفل اشتراك (${name})`, 'info');
    await Promise.all([refreshOverview(), loadSubscriptions(currentSubFilter)]);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openReviewModal(id, type, userName, planName) {
  document.getElementById('reviewReqId').value = id;
  document.getElementById('reviewActionType').value = type;
  document.getElementById('reviewAdminNote').value = '';

  const btn = document.getElementById('reviewConfirmBtn');
  if (type === 'approve') {
    document.getElementById('reviewModalTitle').textContent = 'تأكيد تفعيل الاشتراك';
    document.getElementById('reviewModalDesc').textContent = `تفعيل (${planName}) لحساب المستخدم (${userName}) بعد التحقق من وصول مبلغ التحويل على إنستا باي.`;
    btn.className = 'btn btn-primary btn-sm';
    btn.textContent = 'تأكيد التفعيل';
  } else {
    document.getElementById('reviewModalTitle').textContent = 'رفض طلب التحويل';
    document.getElementById('reviewModalDesc').textContent = `رفض طلب الترقية الخاص بالمستخدم (${userName}). يمكنك كتابة السبب ليظهر له.`;
    btn.className = 'btn btn-danger btn-sm';
    btn.textContent = 'تأكيد الرفض';
  }
  document.getElementById('reviewModal').classList.add('active');
  refreshIcons(document.getElementById('reviewModal'));
}

function closeReviewModal() {
  document.getElementById('reviewModal').classList.remove('active');
}

async function submitReviewDecision(e) {
  e.preventDefault();
  const id = Number(document.getElementById('reviewReqId').value);
  const type = document.getElementById('reviewActionType').value;
  const adminNote = document.getElementById('reviewAdminNote').value.trim();

  try {
    const action = type === 'approve' ? 'admin_approve_request' : 'admin_reject_request';
    const data = await window.wagedApi(action, { id, adminNote });
    closeReviewModal();
    showToast(data.message, type === 'approve' ? 'success' : 'info');
    await Promise.all([refreshOverview(), loadRequests(currentFilter)]);
  } catch (err) {
    showToast(err.message || 'تعذر تنفيذ الإجراء', 'error');
  }
}

// ============================================================
// Users Tab
// ============================================================

function debouncedUserSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadUsers, 250);
}

async function loadUsers() {
  const q = document.getElementById('userSearchInput').value.trim();
  const list = document.getElementById('usersList');
  list.innerHTML = '<div class="card" style="text-align: center; color: var(--text-muted);">جاري التحميل...</div>';

  try {
    const data = await window.wagedApi('admin_users', { q });
    const users = data.users || [];
    cachedUsers = users;

    if (!users.length) {
      list.innerHTML = '<div class="card" style="text-align: center; color: var(--text-muted);">لا يوجد مستخدمون مطابقون للبحث.</div>';
      return;
    }

    list.innerHTML = users.map(u => {
      const t = u.timing || {};
      const suspended = u.account_status === 'suspended';
      return `
        <div class="card" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; padding: 16px 20px;">
          <div>
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <strong>${escapeHtml(u.name)}</strong>
              <span class="badge ${t.isExpired ? 'badge-danger' : (t.isTrial ? 'badge-primary' : (u.plan_id === 'free' ? 'badge-neutral' : 'badge-success'))}">${escapeHtml((u.plan_id || 'free').toUpperCase())}${t.isExpired ? ' (منتهي)' : (t.isTrial ? ' (تجريبي)' : '')}</span>
              ${suspended ? '<span class="badge badge-danger">موقوف</span>' : ''}
              ${u.role === 'super_admin' ? '<span class="badge badge-primary">الحساب الرئيسي</span>' : ''}
              ${u.role === 'admin' ? '<span class="badge badge-primary">مسؤول تفعيل</span>' : ''}
            </div>
            <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 4px;">
              <span class="mono">${escapeHtml(u.email)}</span>
              ${u.phone ? ` — <span class="mono">${escapeHtml(u.phone)}</span>` : ''}
              — رموز QR: ${Number(u.items_count) || 0}
              ${Number(u.deleted_items_count) > 0 ? ` (${Number(u.deleted_items_count)} محذوف)` : ''}
              — طبعات: ${Number(u.print_count) || 0}
              ${u.referral_code ? ` — إحالة: <span class="mono">${escapeHtml(u.referral_code)}</span>` : ''}
              ${t.remainingLabel ? ` — <span>${escapeHtml(t.remainingLabel)}</span>` : ''}
            </div>
          </div>
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <button type="button" class="btn btn-soft btn-sm" data-admin-action="open-controls" data-id="${Number(u.id)}">
              <i data-lucide="sliders-horizontal"></i>
              <span>تحكم بالحساب</span>
            </button>
            <button type="button" class="btn btn-outline btn-sm" data-admin-action="edit-plan" data-id="${Number(u.id)}">
              <i data-lucide="pencil"></i>
              <span>تعديل الباقة</span>
            </button>
          </div>
        </div>
      `;
    }).join('');
    refreshIcons(list);
  } catch (err) {
    list.innerHTML = '<div class="card" style="color: var(--danger);">فشل تحميل المستخدمين</div>';
  }
}

function openManualPlanModal(id, name, currentPlan) {
  document.getElementById('manualPlanUserId').value = id;
  document.getElementById('manualPlanTitle').textContent = `تعديل باقة: ${name}`;
  document.getElementById('manualPlanSelect').value = currentPlan;
  document.getElementById('manualPlanModal').classList.add('active');
}
function closeManualPlanModal() {
  document.getElementById('manualPlanModal').classList.remove('active');
}

async function submitManualPlan(e) {
  e.preventDefault();
  const id = Number(document.getElementById('manualPlanUserId').value);
  const planId = document.getElementById('manualPlanSelect').value;
  const days = Number(document.getElementById('manualPlanDays').value);

  try {
    const data = await window.wagedApi('admin_set_user_plan', { id, planId, days });
    closeManualPlanModal();
    showToast(data.message, 'success');
    await Promise.all([refreshOverview(), loadUsers()]);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ============================================================
// Granular Per-Account Controls Modal (v4.0)
// ============================================================

async function openUserControlsModal(userId) {
  const modal = document.getElementById('userControlsModal');
  const loading = document.getElementById('ctrlLoading');
  const body = document.getElementById('ctrlBody');
  loading.style.display = 'block';
  body.style.display = 'none';
  document.getElementById('ctrlUserId').value = Number(userId);
  document.getElementById('ctrlModalTitle').textContent = 'تحكم كامل بالحساب';
  document.getElementById('ctrlModalSub').textContent = '';
  modal.classList.add('active');

  try {
    const data = await window.wagedApi('admin_get_user_detail', { id: Number(userId) });
    const u = data.user;
    const ent = u.entitlements || {};
    const ov = ent.overrides || {};
    cachedDetailItems = data.items || [];

    document.getElementById('ctrlModalTitle').textContent = `تحكم كامل: ${u.name}`;
    document.getElementById('ctrlModalSub').textContent = `${u.email} — الباقة: ${PLAN_LABELS[u.plan_id] || u.plan_id} (${(u.timing && u.timing.remainingLabel) || ''})`;
    document.getElementById('ctrlAccountStatus').value = u.account_status === 'suspended' ? 'suspended' : 'active';
    document.getElementById('ctrlExtraPrints').value = Number(ent.extraPrints || 0);
    document.getElementById('ctrlResetPrintCount').checked = false;
    document.getElementById('ctrlPrintsUsedLabel').textContent = ent.unlimitedPrints
      ? `مستخدم: ${Number(ent.printsUsed || 0)} (الحد: غير محدود)`
      : `مستخدم: ${Number(ent.printsUsed || 0)} من أصل ${Number(ent.maxPrints || 2)}`;

    OVERRIDE_KEYS.forEach(k => {
      const sel = document.getElementById(`ov_${k}`);
      if (!sel) return;
      if (ov[k] === true) sel.value = 'true';
      else if (ov[k] === false) sel.value = 'false';
      else sel.value = 'inherit';
    });

    renderCtrlItems(cachedDetailItems);
    renderCtrlLogs(data.printLogs || [], data.auditLogs || []);

    loading.style.display = 'none';
    body.style.display = 'block';
    refreshIcons(modal);
  } catch (err) {
    loading.textContent = err.message || 'تعذر تحميل تفاصيل الحساب';
    showToast(err.message || 'تعذر تحميل تفاصيل الحساب', 'error');
  }
}

function closeUserControlsModal() {
  document.getElementById('userControlsModal').classList.remove('active');
}

function renderCtrlItems(items) {
  const container = document.getElementById('ctrlItemsList');
  if (!items.length) {
    container.innerHTML = '<div style="font-size: 12.5px; color: var(--text-muted);">لا توجد رموز QR لهذا الحساب.</div>';
    return;
  }

  container.innerHTML = items.map(item => {
    const isDeleted = Boolean(item.deleted);
    const isDisabled = item.status === 'disabled';
    const badge = isDeleted
      ? '<span class="badge badge-danger">محذوف ناعماً</span>'
      : (isDisabled ? '<span class="badge badge-warning">معطّل</span>' : '<span class="badge badge-success">مفعّل</span>');

    return `
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; background: var(--bg-subtle); border: 1px solid var(--card-border); border-radius: var(--radius-sm);">
        <div>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <strong style="font-size: 13.5px;">${escapeHtml(item.name)}</strong>
            ${badge}
          </div>
          <div class="mono" style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
            ${escapeHtml(item.public_code)}${isDeleted && item.deleted_at ? ` — حُذف: ${escapeHtml(new Date(item.deleted_at).toLocaleDateString('ar-EG'))}` : ''}
          </div>
        </div>
        <div style="display: flex; gap: 6px; flex-wrap: wrap;">
          ${isDeleted ? `
            <button type="button" class="btn btn-primary btn-sm" data-admin-action="toggle-item" data-id="${Number(item.id)}" data-op="restore">
              <i data-lucide="rotate-ccw"></i><span>استعادة</span>
            </button>
          ` : `
            ${isDisabled ? `
              <button type="button" class="btn btn-primary btn-sm" data-admin-action="toggle-item" data-id="${Number(item.id)}" data-op="enable">تفعيل</button>
            ` : `
              <button type="button" class="btn btn-outline btn-sm" data-admin-action="toggle-item" data-id="${Number(item.id)}" data-op="disable">تعطيل</button>
            `}
            <button type="button" class="btn btn-outline btn-sm" style="color: var(--danger);" data-admin-action="toggle-item" data-id="${Number(item.id)}" data-op="soft_delete">حذف ناعم</button>
          `}
        </div>
      </div>
    `;
  }).join('');
}

function renderCtrlLogs(printLogs, auditLogs) {
  const pl = document.getElementById('ctrlPrintLogs');
  if (!printLogs.length) {
    pl.innerHTML = '<div style="color: var(--text-muted);">لا توجد عمليات طباعة مسجلة.</div>';
  } else {
    pl.innerHTML = printLogs.slice(0, 8).map(p => `
      <div style="padding: 7px 10px; background: var(--bg-subtle); border: 1px solid var(--card-border); border-radius: var(--radius-sm);">
        ملصق #${Number(p.item_id) || 0} — ${escapeHtml(p.sticker_type || '')} / ${escapeHtml(p.sticker_theme || '')} (${Number(p.sheet_count) || 1}x)
        <div style="color: var(--text-muted); font-size: 11px;">${escapeHtml(new Date(p.created_at).toLocaleString('ar-EG'))}</div>
      </div>
    `).join('');
  }

  const al = document.getElementById('ctrlAuditLogs');
  if (!auditLogs.length) {
    al.innerHTML = '<div style="color: var(--text-muted);">لا توجد إجراءات إدارية سابقة.</div>';
  } else {
    al.innerHTML = auditLogs.slice(0, 8).map(a => `
      <div style="padding: 7px 10px; background: var(--bg-subtle); border: 1px solid var(--card-border); border-radius: var(--radius-sm);">
        <strong>${escapeHtml(a.action || '')}</strong>
        <div class="mono" style="color: var(--text-muted); font-size: 11px; word-break: break-word;">${escapeHtml(a.details || '')}</div>
        <div style="color: var(--text-muted); font-size: 11px;">${escapeHtml(new Date(a.created_at).toLocaleString('ar-EG'))}</div>
      </div>
    `).join('');
  }
}

async function submitUserControls(e) {
  e.preventDefault();
  const btn = document.getElementById('ctrlSaveBtn');
  const id = Number(document.getElementById('ctrlUserId').value);
  const accountStatus = document.getElementById('ctrlAccountStatus').value;
  const extraPrints = Number(document.getElementById('ctrlExtraPrints').value || 0);
  const resetPrintCount = document.getElementById('ctrlResetPrintCount').checked;

  const overrides = {};
  OVERRIDE_KEYS.forEach(k => {
    const val = document.getElementById(`ov_${k}`).value;
    if (val === 'true') overrides[k] = true;
    else if (val === 'false') overrides[k] = false;
    else overrides[k] = null;
  });

  btn.disabled = true;
  try {
    const data = await window.wagedApi('admin_update_user_controls', {
      id,
      accountStatus,
      extraPrints,
      resetPrintCount,
      overrides
    });
    showToast(data.message || 'تم حفظ التحكمات بنجاح', 'success');
    await Promise.all([
      refreshOverview(),
      activeAdminTab === 'subscriptions' ? loadSubscriptions(currentSubFilter) : loadUsers(),
      openUserControlsModal(id)
    ]);
  } catch (err) {
    showToast(err.message || 'تعذر حفظ التحكمات', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handleAdminToggleItem(itemId, operation) {
  const userId = Number(document.getElementById('ctrlUserId').value);
  try {
    const data = await window.wagedApi('admin_toggle_item', { itemId: Number(itemId), operation });
    showToast(data.message || 'تم تنفيذ الإجراء', 'success');
    await Promise.all([
      openUserControlsModal(userId),
      activeAdminTab === 'subscriptions' ? loadSubscriptions(currentSubFilter) : loadUsers()
    ]);
  } catch (err) {
    showToast(err.message || 'تعذر تحديث الرمز', 'error');
  }
}

// ============================================================
// Referrals Admin Tab (v4.0)
// ============================================================

async function loadReferralsAdmin() {
  const list = document.getElementById('referralsList');
  const redList = document.getElementById('redemptionsList');
  list.innerHTML = '<div style="color: var(--text-muted); text-align: center;">جاري التحميل...</div>';
  redList.innerHTML = '<div style="color: var(--text-muted); text-align: center;">جاري التحميل...</div>';

  try {
    const [refsRes, redsRes] = await Promise.all([
      window.wagedApi('admin_referrals_list'),
      window.wagedApi('admin_referral_redemptions')
    ]);
    const refs = refsRes.referrals || [];
    cachedReferrals = refs;
    const reds = redsRes.redemptions || [];

    if (!refs.length) {
      list.innerHTML = '<div style="color: var(--text-muted); text-align: center; padding: 18px;">لا توجد أكواد إحالة بعد.</div>';
    } else {
      list.innerHTML = refs.map(r => {
        const expText = r.expires_at ? new Date(r.expires_at).toLocaleDateString('ar-EG') : 'مفتوح';
        const maxText = Number(r.max_uses) > 0 ? Number(r.max_uses) : 'مفتوح';
        return `
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 14px; background: var(--bg-subtle); border: 1px solid var(--card-border); border-radius: var(--radius-sm);">
            <div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <strong class="mono" style="font-size: 14.5px;">${escapeHtml(r.code)}</strong>
                <span class="badge ${r.type === 'campaign' ? 'badge-primary' : 'badge-neutral'}">${r.type === 'campaign' ? 'حملة' : 'شخصي'}</span>
                <span class="badge ${r.active ? 'badge-success' : 'badge-danger'}">${r.active ? 'نشط' : 'موقوف'}</span>
                <span class="badge badge-warning">خصم ${escapeHtml(r.discount_percent)}%</span>
              </div>
              <div style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">
                المالك: ${escapeHtml(r.owner_name)} — استخدامات: ${Number(r.uses_count) || 0} / ${escapeHtml(maxText)} — مُكافَأ: ${Number(r.rewarded_count) || 0} — ينتهي: ${escapeHtml(expText)}
              </div>
              ${r.notes ? `<div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">${escapeHtml(r.notes)}</div>` : ''}
            </div>
            <button type="button" class="btn btn-outline btn-sm" style="color: ${r.active ? 'var(--danger)' : 'var(--accent)'};" data-admin-action="toggle-ref" data-id="${Number(r.id)}">
              <i data-lucide="${r.active ? 'pause' : 'play'}"></i>
              <span>${r.active ? 'إيقاف' : 'تفعيل'}</span>
            </button>
          </div>
        `;
      }).join('');
    }

    if (!reds.length) {
      redList.innerHTML = '<div style="color: var(--text-muted); text-align: center; padding: 14px;">لا توجد استخدامات لأكواد الإحالة بعد.</div>';
    } else {
      redList.innerHTML = reds.slice(0, 40).map(x => `
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; background: var(--bg-subtle); border: 1px solid var(--card-border); border-radius: var(--radius-sm); font-size: 12.5px;">
          <div>
            <strong>${escapeHtml(x.referred_name)}</strong> <span class="mono" style="color: var(--text-muted);">(${escapeHtml(x.referred_email)})</span>
            — عبر <span class="mono">${escapeHtml(x.referral_code)}</span> (${escapeHtml(x.referrer_name)})
            <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
              خصم ${escapeHtml(x.discount_percent)}% — أيام ضيف: +${Number(x.referee_bonus_days) || 0} — مكافأة مُحيل: +${Number(x.referrer_bonus_days) || 0}
            </div>
          </div>
          <span class="badge ${x.status === 'rewarded' ? 'badge-success' : 'badge-warning'}">${x.status === 'rewarded' ? 'تمت المكافأة' : 'بانتظار الدفع'}</span>
        </div>
      `).join('');
    }
    refreshIcons(document.getElementById('referralsSection'));
  } catch (err) {
    list.innerHTML = '<div style="color: var(--danger);">فشل تحميل أكواد الإحالة</div>';
  }
}

async function handleCreateReferral(e) {
  e.preventDefault();
  const btn = document.getElementById('createRefBtn');
  btn.disabled = true;

  const expDate = document.getElementById('refExpiresInput').value;
  const payload = {
    code: document.getElementById('refCodeInput').value.trim().toUpperCase(),
    discountPercent: Number(document.getElementById('refDiscountInput').value || 0),
    maxUses: Number(document.getElementById('refMaxUsesInput').value || 0),
    refereeBonusDays: Number(document.getElementById('refRefereeBonusInput').value || 0),
    referrerBonusDays: Number(document.getElementById('refReferrerBonusInput').value || 0),
    expiresAt: expDate ? new Date(`${expDate}T23:59:59Z`).toISOString() : '',
    notes: document.getElementById('refNotesInput').value.trim()
  };

  try {
    const data = await window.wagedApi('admin_referral_create', payload);
    showToast(data.message, 'success');
    e.target.reset();
    document.getElementById('refDiscountInput').value = 15;
    document.getElementById('refMaxUsesInput').value = 100;
    document.getElementById('refRefereeBonusInput').value = 0;
    document.getElementById('refReferrerBonusInput').value = 0;
    await Promise.all([refreshOverview(), loadReferralsAdmin()]);
  } catch (err) {
    showToast(err.message || 'تعذر إنشاء الكود', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function toggleReferralActive(id, nextActive) {
  try {
    const data = await window.wagedApi('admin_referral_toggle', { id: Number(id), active: Boolean(nextActive) });
    showToast(data.message, 'info');
    await Promise.all([refreshOverview(), loadReferralsAdmin()]);
  } catch (err) {
    showToast(err.message || 'تعذر تغيير حالة الكود', 'error');
  }
}

// ============================================================
// Admins Management (Super Admin only)
// ============================================================

async function loadAdmins() {
  const list = document.getElementById('adminsList');
  list.innerHTML = '<div style="color: var(--text-muted); text-align: center;">جاري التحميل...</div>';

  try {
    const data = await window.wagedApi('admin_list_admins');
    const admins = data.admins || [];
    cachedAdmins = admins;

    list.innerHTML = admins.map(a => `
      <div style="display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; background: var(--bg-subtle); border: 1px solid var(--card-border); border-radius: var(--radius-sm); gap: 10px; flex-wrap: wrap;">
        <div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <strong style="font-size: 14px;">${escapeHtml(a.name)}</strong>
            <span class="badge ${a.role === 'super_admin' ? 'badge-primary' : 'badge-success'}">
              ${a.role === 'super_admin' ? 'الحساب الرئيسي' : 'مسؤول تفعيل'}
            </span>
          </div>
          <div class="mono" style="font-size: 12px; color: var(--text-muted); margin-top: 2px;">${escapeHtml(a.email)}</div>
        </div>
        ${a.role !== 'super_admin' ? `
          <button type="button" class="btn btn-outline btn-sm" style="color: var(--danger);" data-admin-action="revoke-admin" data-id="${Number(a.id)}">
            <i data-lucide="trash-2"></i>
            <span>إزالة</span>
          </button>
        ` : ''}
      </div>
    `).join('');
    refreshIcons(list);
  } catch (err) {
    console.error(err);
  }
}

async function handleAddAdmin(e) {
  e.preventDefault();
  const btn = document.getElementById('addAdminBtn');
  btn.disabled = true;

  const payload = {
    email: document.getElementById('newAdminEmail').value.trim(),
    name: document.getElementById('newAdminName').value.trim(),
    password: document.getElementById('newAdminPass').value
  };

  try {
    const data = await window.wagedApi('admin_add_admin', payload);
    showToast(data.message, 'success');
    e.target.reset();
    await loadAdmins();
  } catch (err) {
    showToast(err.message || 'فشل إضافة المسؤول', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function revokeAdmin(id, email) {
  try {
    await window.wagedApi('admin_revoke_admin', { id: Number(id) });
    showToast(`تمت إزالة صلاحية المسؤول عن ${email}`, 'info');
    await loadAdmins();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
