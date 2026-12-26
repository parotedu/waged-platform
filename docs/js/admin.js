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

const PLAN_LABELS = {
  free: 'المجانية',
  pro: 'الاحترافية (Pro)',
  business: 'الأعمال (Business)'
};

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
  document.getElementById('statExpiringSoon').textContent = stats.expiringSoonUsers || 0;
  document.getElementById('statExpired').textContent = stats.expiredUsers || 0;
  document.getElementById('expiredCountTab').textContent = stats.expiredUsers || 0;
  document.getElementById('statTotalUsers').textContent = stats.totalUsers;
}

function showAdminTab(tab) {
  activeAdminTab = tab;
  const map = {
    requests: ['requestsSection', 'tabReqBtn'],
    subscriptions: ['subscriptionsSection', 'tabSubsBtn'],
    users: ['usersSection', 'tabUsersBtn'],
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
  else if (tab === 'admins') loadAdmins();
}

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

    const planNames = PLAN_LABELS;
    const statusBadge = {
      pending: '<span class="badge badge-warning">قيد المراجعة</span>',
      approved: '<span class="badge badge-success">تم التفعيل</span>',
      rejected: '<span class="badge badge-danger">مرفوض</span>'
    };

    list.innerHTML = requests.map(r => `
      <div class="card" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px;">
        <div style="flex: 1; min-width: 260px;">
          <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px; flex-wrap: wrap;">
            <strong style="font-size: 16px;">${escapeHtml(r.user_name)}</strong>
            <span class="badge badge-primary">${escapeHtml(planNames[r.plan_id] || r.plan_id)} (${r.billing_cycle === 'yearly' ? 'سنوي' : 'شهري'})</span>
            ${statusBadge[r.status] || ''}
          </div>
          <div style="font-size: 13px; color: var(--text-secondary); display: flex; gap: 14px; flex-wrap: wrap;">
            <span>البريد: <span class="mono">${escapeHtml(r.user_email)}</span></span>
            <span>المبلغ: <strong>${escapeHtml(r.amount)} ${escapeHtml(r.currency)}</strong></span>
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
    `).join('');
    refreshIcons(list);
  } catch (err) {
    if (!silent) list.innerHTML = '<div class="card" style="color: var(--danger);">فشل تحميل الطلبات</div>';
  }
}

// ============================================================
// Subscriptions Tracking, Countdown, Extension & Lock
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

    const planNames = PLAN_LABELS;
    const stateBadges = {
      active: '<span class="badge badge-success">اشتراك نشط</span>',
      expiring_soon: '<span class="badge badge-warning">ينتهي قريباً</span>',
      expired: '<span class="badge badge-danger">منتهي ومقفول</span>',
      free: '<span class="badge badge-neutral">مجاني</span>'
    };

    list.innerHTML = subs.map(s => {
      const t = s.timing || {};
      const expDateText = s.subscription_expires_at
        ? new Date(s.subscription_expires_at).toLocaleString('ar-EG')
        : '—';

      return `
        <div class="card" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 14px; padding: 18px 20px;">
          <div style="flex: 1; min-width: 260px;">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
              <strong style="font-size: 15.5px;">${escapeHtml(s.name)}</strong>
              <span class="badge badge-primary">${escapeHtml(planNames[s.plan_id] || s.plan_id)}</span>
              ${stateBadges[t.state] || ''}
            </div>
            <div style="font-size: 13px; color: var(--text-secondary); display: flex; gap: 14px; flex-wrap: wrap;">
              <span>البريد: <span class="mono">${escapeHtml(s.email)}</span></span>
              ${s.phone ? `<span>الهاتف: <span class="mono">${escapeHtml(s.phone)}</span></span>` : ''}
              <span>رموز QR: <strong>${Number(s.items_count) || 0}</strong></span>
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
            <button type="button" class="btn btn-primary btn-sm" data-admin-action="quick-extend" data-id="${Number(s.id)}">
              <i data-lucide="plus"></i>
              <span>تمديد +30 يوم</span>
            </button>
            <button type="button" class="btn btn-outline btn-sm" data-admin-action="open-extend" data-id="${Number(s.id)}">
              <i data-lucide="pencil"></i>
              <span>تمديد مخصص</span>
            </button>
            ${t.isPaid && !t.isExpired ? `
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
      return `
        <div class="card" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; padding: 16px 20px;">
          <div>
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <strong>${escapeHtml(u.name)}</strong>
              <span class="badge ${t.isExpired ? 'badge-danger' : (u.plan_id === 'free' ? 'badge-neutral' : 'badge-success')}">${escapeHtml((u.plan_id || 'free').toUpperCase())}${t.isExpired ? ' (منتهي)' : ''}</span>
              ${u.role === 'super_admin' ? '<span class="badge badge-primary">الحساب الرئيسي</span>' : ''}
              ${u.role === 'admin' ? '<span class="badge badge-primary">مسؤول تفعيل</span>' : ''}
            </div>
            <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 4px;">
              <span class="mono">${escapeHtml(u.email)}</span>
              ${u.phone ? ` — <span class="mono">${escapeHtml(u.phone)}</span>` : ''}
              — رموز QR: ${Number(u.items_count) || 0}
              ${t.remainingLabel ? ` — <span>${escapeHtml(t.remainingLabel)}</span>` : ''}
            </div>
          </div>
          <button type="button" class="btn btn-outline btn-sm" data-admin-action="edit-plan" data-id="${Number(u.id)}">
            <i data-lucide="pencil"></i>
            <span>تعديل الباقة</span>
          </button>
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
