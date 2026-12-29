let currentUser = null;
let userEnt = null;
let userItems = [];
let allPlans = [];
let subInfo = null;
let referralInfo = null;
let activeChatId = null;
let activeTab = 'items';
let renderedDashMsgIds = new Set();
let chatPollTimer = null;
let convPollTimer = null;
let activeIpDiscount = 0;

function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

let confirmCallback = null;
function askConfirm(title, text, onYes) {
  document.getElementById('confirmTitle').textContent = title;
  document.getElementById('confirmText').textContent = text;
  confirmCallback = onYes;
  document.getElementById('confirmModal').classList.add('active');
}
function closeConfirmModal() {
  document.getElementById('confirmModal').classList.remove('active');
  confirmCallback = null;
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.dropdown-wrap')) {
    document.querySelectorAll('.dropdown-menu.open').forEach(m => m.classList.remove('open'));
  }

  const chatCard = e.target.closest('[data-chat-id]');
  if (chatCard) {
    openChat(Number(chatCard.dataset.chatId));
    return;
  }

  const planBtn = e.target.closest('[data-plan-id]');
  if (planBtn && !planBtn.disabled) {
    openInstapayModal(String(planBtn.dataset.planId));
    return;
  }

  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const itemId = Number(btn.dataset.id);
  const item = userItems.find(i => Number(i.id) === itemId);

  if (action === 'toggle-menu') {
    const menu = btn.parentElement.querySelector('.dropdown-menu');
    const wasOpen = menu.classList.contains('open');
    document.querySelectorAll('.dropdown-menu.open').forEach(m => m.classList.remove('open'));
    if (!wasOpen) menu.classList.add('open');
    return;
  }

  if (action === 'delete-chat') {
    deleteActiveChat(Number(btn.dataset.id));
    return;
  }

  document.querySelectorAll('.dropdown-menu.open').forEach(m => m.classList.remove('open'));
  if (!item) return;

  if (action === 'copy') copyScanLink(item.scanUrl);
  else if (action === 'edit') openEditModal(item.id);
  else if (action === 'toggle-lost') toggleLostStatus(item);
  else if (action === 'scans') viewScans(item.id, item.name);
  else if (action === 'delete') deleteItem(item.id);
});

document.addEventListener('DOMContentLoaded', async () => {
  const yesBtn = document.getElementById('confirmYesBtn');
  if (yesBtn) {
    yesBtn.addEventListener('click', () => {
      if (confirmCallback) confirmCallback();
      closeConfirmModal();
    });
  }

  if (!window.isApiConfigured()) {
    showToast('لم يتم ضبط رابط Google Apps Script بعد في docs/js/config.js', 'error');
    const grid = document.getElementById('itemsGrid');
    if (grid) {
      grid.innerHTML = '<div class="card" style="grid-column:1/-1;text-align:center;padding:36px;color:var(--danger);">يرجى إضافة رابط Web App الخاص بـ Google Apps Script في ملف <code>docs/js/config.js</code></div>';
    }
    return;
  }

  if (!window.getWagedToken()) {
    window.location.href = 'login.html';
    return;
  }

  await loadUserData();
  await Promise.all([loadItems(), loadConversations(), loadSubscription(), loadReferrals()]);
  startSmartPolling();

  const params = new URLSearchParams(window.location.search);
  const openChatId = params.get('openChat');
  const openTab = params.get('tab');
  const upgradePlan = params.get('upgrade');

  if (openChatId) {
    showDashboardTab('inbox');
    setTimeout(() => openChat(openChatId), 250);
  } else if (openTab) {
    showDashboardTab(openTab);
    if (openTab === 'billing' && upgradePlan) {
      showToast('اختر دورة الدفع واضغط الدفع عبر إنستا باي لتفعيل باقتك', 'info');
    }
  }
});

function startSmartPolling() {
  stopSmartPolling();
  chatPollTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (activeTab === 'inbox' && activeChatId) {
      pollActiveChatMessages();
    }
  }, 4000);

  convPollTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (activeTab === 'inbox') {
      loadConversations(true);
    }
  }, 15000);
}

function stopSmartPolling() {
  if (chatPollTimer) { clearInterval(chatPollTimer); chatPollTimer = null; }
  if (convPollTimer) { clearInterval(convPollTimer); convPollTimer = null; }
}

async function loadUserData() {
  try {
    const data = await window.wagedApi('auth_me');
    currentUser = data.user;
    userEnt = data.user.entitlements || {};

    document.getElementById('userNameBadge').textContent = currentUser.name;
    let badgeText = currentUser.plan?.name || 'الباقة المجانية';
    if (userEnt.isTrial) badgeText = 'تجريبي: باقة الأعمال';
    document.getElementById('userPlanBadge').textContent = badgeText;

    const adminLink = document.getElementById('adminConsoleLink');
    if (adminLink) {
      adminLink.style.display = (currentUser.role === 'admin' || currentUser.role === 'super_admin') ? 'inline-flex' : 'none';
    }

    // Print quota stat
    const statPrints = document.getElementById('statPrints');
    if (statPrints) {
      statPrints.textContent = userEnt.unlimitedPrints
        ? '∞'
        : `${userEnt.printsRemaining} / ${userEnt.maxPrints}`;
    }

    // Trial banner
    const trialBanner = document.getElementById('trialAlertBanner');
    if (trialBanner) {
      if (userEnt.isTrial && currentUser.timing && !currentUser.timing.isExpired) {
        trialBanner.style.display = 'flex';
        document.getElementById('trialAlertText').textContent =
          `${currentUser.timing.remainingLabel} — استمتع بجميع المزايا مجاناً، وبعد انتهائها تتوقف رموزك مؤقتاً مع حفظها كاملة حتى تشترك.`;
        refreshIcons(trialBanner);
      } else {
        trialBanner.style.display = 'none';
      }
    }

    // Expired / Free paused banner
    const expiredBanner = document.getElementById('expiredAlertBanner');
    if (expiredBanner) {
      if (userEnt.accountLocked) {
        expiredBanner.style.display = 'flex';
        document.getElementById('expiredAlertText').textContent = 'تم إيقاف حسابك مؤقتاً من قبل الإدارة. يرجى التواصل مع الدعم الفني.';
        refreshIcons(expiredBanner);
      } else if (userEnt.forceQrPause) {
        expiredBanner.style.display = 'flex';
        document.getElementById('expiredAlertText').textContent = 'تم إيقاف رموز QR مؤقتاً على حسابك من قبل الإدارة.';
        refreshIcons(expiredBanner);
      } else if (userEnt.maxActiveItems <= 0) {
        expiredBanner.style.display = 'flex';
        document.getElementById('expiredAlertText').textContent =
          `${currentUser.timing?.remainingLabel || 'انتهت الفترة التجريبية'}. جميع رموزك محفوظة بأمان ولن تُحذف — اشترك لتعود للعمل فوراً.`;
        refreshIcons(expiredBanner);
      } else {
        expiredBanner.style.display = 'none';
      }
    }

    // Lock create QR button visually if free/expired (still clickable to open billing prompt!)
    const createBtn = document.getElementById('createQrHeroBtn');
    if (createBtn) {
      if (userEnt.maxActiveItems <= 0) {
        createBtn.innerHTML = '<i data-lucide="lock"></i><span>إنشاء رمز QR (يتطلب اشتراك)</span>';
      } else {
        createBtn.innerHTML = '<i data-lucide="plus"></i><span>إنشاء رمز QR جديد</span>';
      }
      refreshIcons(createBtn);
    }

    const nameEl = document.getElementById('settingsName');
    const emailEl = document.getElementById('settingsEmail');
    const phoneEl = document.getElementById('settingsPhone');
    if (nameEl) nameEl.value = currentUser.name || '';
    if (emailEl) emailEl.value = currentUser.email || '';
    if (phoneEl) phoneEl.value = currentUser.phone || '';

    updateTelegramUI(currentUser);
  } catch (err) {
    console.error(err);
    if (err.status === 401) {
      window.setWagedToken('');
      window.location.href = 'login.html';
    } else {
      showToast(err.message || 'تعذر تحميل بيانات الحساب', 'error');
    }
  }
}

function updateTelegramUI(user) {
  const ent = user.entitlements || {};
  const banner = document.getElementById('telegramBanner');
  const pill = document.getElementById('tgConnectedPill');
  const actionContainer = document.getElementById('tgActionContainer');
  const settingsInfo = document.getElementById('settingsTgInfo');
  const settingsActions = document.getElementById('settingsTgActions');
  const lockBadge = document.getElementById('settingsTgLockBadge');
  const openBotBtn = document.getElementById('tgOpenBotBtn');

  const safeBotUrl = window.safeTelegramUrl(user.telegramBotUrl);
  if (openBotBtn) {
    if (safeBotUrl) {
      openBotBtn.style.display = 'inline-flex';
      openBotBtn.href = safeBotUrl;
    } else {
      openBotBtn.style.display = 'none';
      openBotBtn.removeAttribute('href');
    }
  }

  // Telegram Bot LOCKED on Free plan (visible with Lock badge!)
  if (!ent.telegramAlerts) {
    if (pill) {
      pill.style.display = 'inline-flex';
      pill.className = 'locked-badge';
      pill.innerHTML = '<i data-lucide="lock" style="width:12px;height:12px;"></i><span>تليجرام مقفول</span>';
      pill.style.cursor = 'pointer';
      pill.onclick = () => showDashboardTab('billing');
      refreshIcons(pill);
    }
    if (banner) {
      banner.style.display = 'flex';
      document.getElementById('tgBannerIcon').innerHTML = '<i data-lucide="lock"></i>';
      document.getElementById('tgBannerIcon').style.color = 'var(--warning)';
      document.getElementById('tgBannerTitle').textContent = 'بوت تليجرام الفوري (ميزة مدفوعة — مقفولة في المجانية)';
      document.getElementById('tgBannerDesc').textContent = 'قم بالترقية إلى الباقة الاحترافية أو الأعمال لربط بوت تليجرام واستلام الإشعارات الفورية.';
      if (actionContainer) {
        actionContainer.innerHTML = '<button type="button" class="btn btn-primary btn-sm" onclick="showDashboardTab(\'billing\')"><i data-lucide="lock"></i><span>ترقية لتفعيل البوت</span></button>';
      }
      refreshIcons(banner);
    }
    if (lockBadge) lockBadge.style.display = 'inline-flex';
    if (settingsInfo) settingsInfo.textContent = 'ميزة ربط بوت تليجرام غير متاحة في الباقة المجانية. قم بالترقية لتفعيلها.';
    if (settingsActions) {
      settingsActions.innerHTML = '<button type="button" class="btn btn-primary btn-sm" onclick="showDashboardTab(\'billing\')"><i data-lucide="lock"></i><span>ترقية لفتح الميزة</span></button>';
      refreshIcons(settingsActions);
    }
    return;
  }

  if (lockBadge) lockBadge.style.display = 'none';
  if (user.telegram_chat_id) {
    if (banner) banner.style.display = 'none';
    if (pill) {
      pill.style.display = 'inline-flex';
      pill.className = 'badge badge-success';
      pill.innerHTML = '<i data-lucide="check-circle-2"></i><span>تليجرام متصل</span>';
      pill.style.cursor = 'pointer';
      pill.onclick = () => showDashboardTab('settings');
      refreshIcons(pill);
    }
    if (settingsInfo) settingsInfo.innerHTML = `بوت تليجرام متصل بنجاح بحسابك (<code>${escapeHtml(user.telegram_chat_id)}</code>).`;
    if (settingsActions) {
      settingsActions.innerHTML = `
        <button type="button" class="btn btn-primary btn-sm" onclick="testTelegramAlert()"><i data-lucide="send"></i><span>إرسال إشعار تجريبي</span></button>
        <button type="button" class="btn btn-outline btn-sm" onclick="unlinkTelegram()" style="color: var(--danger);"><i data-lucide="x"></i><span>إلغاء الربط</span></button>
      `;
    }
  } else {
    if (pill) pill.style.display = 'none';
    if (banner) {
      banner.style.display = 'flex';
      document.getElementById('tgBannerIcon').innerHTML = '<i data-lucide="send"></i>';
      document.getElementById('tgBannerIcon').style.color = 'var(--primary)';
      document.getElementById('tgBannerTitle').textContent = 'اربط بوت تليجرام لاستقبال التنبيهات الفورية';
      document.getElementById('tgBannerDesc').textContent = 'اضغط Start في البوت، خُذ الكود المرسل إليك (WGD-XXXX-XXXX) وألصقه هنا.';
      if (actionContainer) {
        actionContainer.innerHTML = `${safeBotUrl ? `<a href="${safeBotUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-soft btn-sm"><i data-lucide="send"></i><span>فتح البوت</span></a>` : ''}<button type="button" class="btn btn-primary btn-sm" onclick="openTgModal()"><i data-lucide="key-round"></i><span>إدخال كود الربط</span></button>`;
      }
      refreshIcons(banner);
    }
    if (settingsInfo) settingsInfo.textContent = 'افتح بوت واجد واضغط Start، ثم أدخل الكود هنا لربط حسابك بأمان.';
    if (settingsActions) {
      settingsActions.innerHTML = `<button type="button" class="btn btn-primary btn-sm" onclick="openTgModal()"><i data-lucide="key-round"></i><span>ربط بالكود</span></button>`;
    }
  }
  if (settingsActions) refreshIcons(settingsActions);
}

async function testTelegramAlert() {
  try {
    const data = await window.wagedApi('auth_test_telegram');
    showToast(data.message || 'تم الإرسال', 'success');
  } catch (err) {
    if (err.upgradeRequired) showDashboardTab('billing');
    showToast(err.message, 'error');
  }
}

async function loadItems() {
  try {
    const data = await window.wagedApi('items_list');
    const items = data.items || [];
    if (data.entitlements) userEnt = data.entitlements;

    await Promise.all(items.map(async (item) => {
      if (!item.qrDataUrl && item.scanUrl) {
        item.qrDataUrl = await window.generateQrDataUrl(item.scanUrl, 320);
      }
    }));

    userItems = items;

    const activeCount = userItems.filter(i => i.operational).length;
    const maxItems = userEnt?.maxActiveItems ?? 0;
    document.getElementById('statItems').textContent = maxItems <= 0
      ? `${activeCount} / 0`
      : `${activeCount} / ${maxItems > 999 ? '∞' : maxItems}`;
    const totalScans = userItems.reduce((acc, item) => acc + (Number(item.scan_count) || 0), 0);
    const totalChats = userItems.reduce((acc, item) => acc + (Number(item.chat_count) || 0), 0);
    document.getElementById('statScans').textContent = totalScans;
    document.getElementById('statChats').textContent = totalChats;

    const grid = document.getElementById('itemsGrid');
    if (userItems.length === 0) {
      const canCreate = maxItems > 0;
      grid.innerHTML = `
        <div class="card" style="grid-column: 1/-1; text-align: center; padding: 48px 20px; background: var(--bg-subtle); border-style: dashed;">
          <div class="stat-icon" style="width: 54px; height: 54px; margin: 0 auto 14px; border-radius: 14px;">
            <i data-lucide="${canCreate ? 'qr-code' : 'lock'}" style="width: 26px; height: 26px;"></i>
          </div>
          <h3 style="font-size: 18px; font-weight: 700; margin-bottom: 6px;">${canCreate ? 'أنشئ أول رمز QR في ثوانٍ' : 'اشترك لتفعيل إنشاء واستقبال رموز QR'}</h3>
          <p style="color: var(--text-muted); font-size: 13.5px; margin-bottom: 20px;">${canCreate ? 'اختر نوع الغرض للبدء السريع، أو اضغط إنشاء رمز جديد' : 'يمكنك الترقية عبر إنستا باي لإعادة فتح كافة الميزات فوراً'}</p>
          <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
            ${canCreate ? `
              <button type="button" class="btn btn-primary btn-sm" onclick="openCreateModal('car')"><i data-lucide="car"></i><span>إضافة سيارة</span></button>
              <button type="button" class="btn btn-outline btn-sm" onclick="openCreateModal('laptop')"><i data-lucide="laptop"></i><span>إضافة لابتوب</span></button>
              <button type="button" class="btn btn-outline btn-sm" onclick="openCreateModal('bag')"><i data-lucide="briefcase"></i><span>إضافة حقيبة / مفاتيح</span></button>
            ` : `
              <button type="button" class="btn btn-primary btn-sm" onclick="showDashboardTab('billing')"><i data-lucide="credit-card"></i><span>عرض الباقات</span></button>
            `}
          </div>
        </div>
      `;
      refreshIcons(grid);
      return;
    }

    const catMeta = {
      car: { icon: 'car', label: 'سيارة' },
      laptop: { icon: 'laptop', label: 'لابتوب' },
      bag: { icon: 'briefcase', label: 'حقيبة' },
      keys: { icon: 'key-round', label: 'مفاتيح' },
      pet: { icon: 'tag', label: 'أليف' },
      other: { icon: 'package', label: 'غرض' }
    };

    const lostLocked = !(userEnt && userEnt.lostMode);

    grid.innerHTML = userItems.map(item => {
      const meta = catMeta[item.category] || catMeta.other;

      let statusBadge = '<span class="badge badge-success"><i data-lucide="check-circle-2"></i><span>نشط</span></span>';
      if (item.lockedByExpiration) {
        statusBadge = '<span class="badge badge-danger"><i data-lucide="lock"></i><span>موقوف (محفوظ)</span></span>';
      } else if (item.status === 'lost') {
        statusBadge = '<span class="badge badge-danger"><i data-lucide="alert-triangle"></i><span>مفقود</span></span>';
      } else if (item.status === 'disabled') {
        statusBadge = '<span class="badge badge-warning"><i data-lucide="pause-circle"></i><span>معطل</span></span>';
      }

      const lostLabel = lostLocked ? 'وضع المفقودات (مقفول)' : (item.status === 'lost' ? 'إنهاء وضع المفقود' : 'تفعيل وضع المفقود');
      const lostIcon = lostLocked ? 'lock' : (item.status === 'lost' ? 'check-circle-2' : 'alert-triangle');

      return `
        <div class="card item-card" style="${item.lockedByExpiration ? 'opacity: 0.88; border-style: dashed;' : ''}">
          <div>
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
              <div>
                <div style="display: flex; gap: 6px; margin-bottom: 7px; flex-wrap: wrap;">
                  <span class="badge badge-primary"><i data-lucide="${meta.icon}"></i><span>${meta.label}</span></span>
                  ${statusBadge}
                </div>
                <h3 style="font-size: 16.5px; font-weight: 700;">${escapeHtml(item.name)}</h3>
              </div>
              <span class="badge badge-neutral">${Number(item.scan_count) || 0} مسح</span>
            </div>

            <div class="item-qr-frame" oncontextmenu="return false">
              <img class="qr-protected" src="${window.safeQrDataUrl(item.qrDataUrl)}" alt="QR Code" draggable="false" oncontextmenu="return false">
              <div class="item-qr-code-text">${escapeHtml(item.public_code)}</div>
            </div>
            ${item.lockedByExpiration ? `<div style="font-size: 11.5px; color: var(--danger); text-align: center; margin-top: 6px;">لا يستقبل رسائل حالياً — جدّد الاشتراك لإعادة التفعيل فوراً</div>` : ''}
          </div>

          <div class="item-card-footer">
            <a href="print.html?code=${encodeURIComponent(item.public_code)}" class="btn btn-primary btn-sm" style="flex: 1;">
              <i data-lucide="printer"></i><span>طباعة من المنصة</span>
            </a>
            <button type="button" class="btn btn-outline btn-sm" data-action="copy" data-id="${Number(item.id)}" title="نسخ رابط المسح">
              <i data-lucide="copy"></i>
            </button>
            <a href="scan.html?code=${encodeURIComponent(item.public_code)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm" title="معاينة صفحة المسح">
              <i data-lucide="external-link"></i>
            </a>
            <div class="dropdown-wrap">
              <button type="button" class="btn btn-outline btn-sm" data-action="toggle-menu" data-id="${Number(item.id)}" title="خيارات إضافية">
                <i data-lucide="more-horizontal"></i>
              </button>
              <div class="dropdown-menu">
                <button type="button" class="dropdown-item" data-action="edit" data-id="${Number(item.id)}">
                  <i data-lucide="pencil"></i><span>تعديل التفاصيل</span>
                </button>
                <button type="button" class="dropdown-item" data-action="toggle-lost" data-id="${Number(item.id)}">
                  <i data-lucide="${lostIcon}"></i><span>${lostLabel}</span>
                </button>
                <button type="button" class="dropdown-item" data-action="scans" data-id="${Number(item.id)}">
                  <i data-lucide="map-pin"></i><span>سجل المواقع</span>
                </button>
                <button type="button" class="dropdown-item danger" data-action="delete" data-id="${Number(item.id)}">
                  <i data-lucide="trash-2"></i><span>حذف الرمز</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');
    refreshIcons(grid);
  } catch (err) {
    console.error(err);
    showToast(err.message || 'تعذر تحميل رموز QR', 'error');
  }
}

async function toggleLostStatus(item) {
  if (!(userEnt && userEnt.lostMode)) {
    showToast('وضع الطوارئ والمفقودات متاح في الباقات المدفوعة فقط.', 'warning');
    showDashboardTab('billing');
    return;
  }
  const nextStatus = item.status === 'lost' ? 'active' : 'lost';
  try {
    await window.wagedApi('items_update', { id: item.id, status: nextStatus });
    showToast(nextStatus === 'lost' ? 'تم تفعيل وضع المفقودات العاجل' : 'تمت إعادة الغرض للوضع الطبيعي', 'success');
    await loadItems();
  } catch (err) {
    if (err.upgradeRequired) showDashboardTab('billing');
    showToast(err.message, 'error');
  }
}

function showDashboardTab(tab) {
  activeTab = tab;
  const tabs = ['items', 'inbox', 'referrals', 'billing', 'settings'];
  tabs.forEach(t => {
    const sec = document.getElementById(`${t}Section`);
    const btn = document.getElementById(`tab${t.charAt(0).toUpperCase() + t.slice(1)}Btn`);
    if (sec) sec.style.display = t === tab ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', t === tab);
  });

  if (tab === 'inbox') {
    loadConversations();
    if (activeChatId) pollActiveChatMessages();
  } else if (tab === 'referrals') {
    loadReferrals();
  } else if (tab === 'billing') {
    loadSubscription();
  }
}

// ============================================================
// Referrals Tab
// ============================================================
async function loadReferrals() {
  try {
    const data = await window.wagedApi('referral_me');
    referralInfo = data;

    document.getElementById('myReferralCode').textContent = data.referralCode || '---';
    document.getElementById('refBonusBadge').textContent = `+${data.referrerBonusDays} أيام لكل مشترك`;
    document.getElementById('refProgramDesc').textContent =
      `صديقك يحصل على خصم ${data.discountPercent}% على أول اشتراك + ${data.refereeBonusDays} أيام إضافية بالتجربة، وأنت تحصل على ${data.referrerBonusDays} أيام مجانية فور اعتماد أول اشتراك مدفوع له.`;

    const waBtn = document.getElementById('refWhatsappShareBtn');
    if (waBtn) {
      const shareText = `جرّب منصة واجد (Waged) مجاناً لمدة ${15 + (data.refereeBonusDays || 0)} يوماً بكودي (${data.referralCode}) واحصل على خصم ${data.discountPercent}% عند الاشتراك:\n${data.shareLink}`;
      waBtn.href = `https://wa.me/?text=${encodeURIComponent(shareText)}`;
    }

    const ownDisc = document.getElementById('ownDiscountBanner');
    if (ownDisc) {
      if (data.ownPendingDiscount) {
        ownDisc.style.display = 'block';
        ownDisc.textContent = `لديك خصم فعّال من كود (${data.ownPendingDiscount.code}) بنسبة ${data.ownPendingDiscount.discountPercent}% سيُطبق تلقائياً عند أول اشتراك مدفوع!`;
      } else {
        ownDisc.style.display = 'none';
      }
    }

    document.getElementById('refStatSignups').textContent = data.stats.totalSignups;
    document.getElementById('refStatPending').textContent = data.stats.pendingCount;
    document.getElementById('refStatRewarded').textContent = data.stats.rewardedCount;
    document.getElementById('refStatDays').textContent = data.stats.totalBonusDaysEarned;

    const list = document.getElementById('refHistoryList');
    if (!data.history || !data.history.length) {
      list.textContent = 'لم يتم استخدام كودك بعد. شاركه مع أصدقائك لتربح أياماً مجانية!';
      return;
    }
    list.innerHTML = `<div style="display:flex;flex-direction:column;gap:8px;">${data.history.map(h => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:11px 14px;background:var(--bg-subtle);border:1px solid var(--card-border);border-radius:10px;flex-wrap:wrap;gap:8px;">
        <div>
          <strong>${escapeHtml(h.referredName)}</strong>
          <div style="font-size:11.5px;color:var(--text-muted);">${new Date(h.created_at).toLocaleDateString('ar-EG')}</div>
        </div>
        <span class="badge ${h.status === 'rewarded' ? 'badge-success' : 'badge-warning'}">
          ${h.status === 'rewarded' ? `تمت المكافأة (+${h.bonusDays} يوم)` : 'بانتظار أول اشتراك مدفوع'}
        </span>
      </div>`).join('')}</div>`;
  } catch (err) {
    console.error(err);
  }
}

function copyMyReferralCode() {
  if (!referralInfo?.referralCode) return;
  navigator.clipboard.writeText(referralInfo.referralCode).then(() => {
    showToast(`تم نسخ كود الإحالة: ${referralInfo.referralCode}`, 'success');
  });
}

function copyMyReferralLink() {
  if (!referralInfo?.shareLink) return;
  navigator.clipboard.writeText(referralInfo.shareLink).then(() => {
    showToast('تم نسخ رابط الدعوة المباشر بنجاح', 'success');
  });
}

// ============================================================
// Inbox & Chat Polling
// ============================================================
async function loadConversations(silent = false) {
  try {
    const data = await window.wagedApi('chat_conversations');
    const convs = data.conversations || [];

    const unreadTotal = convs.reduce((acc, c) => acc + (Number(c.unread_owner) || 0), 0);
    document.getElementById('inboxBadge').textContent = unreadTotal > 0 ? `${unreadTotal} جديد` : convs.length;

    const list = document.getElementById('conversationsList');
    if (!list) return;
    if (convs.length === 0) {
      list.innerHTML = '<div style="color: var(--text-muted); font-size: 13px; text-align: center; padding: 36px 10px;">لا توجد محادثات حتى الآن.</div>';
      return;
    }

    list.innerHTML = convs.map(c => `
      <div data-chat-id="${Number(c.chat_id)}" style="padding: 12px; border-radius: var(--radius-sm); border: 1px solid ${activeChatId == c.chat_id ? 'var(--primary)' : 'var(--card-border)'}; background: ${activeChatId == c.chat_id ? 'var(--primary-light)' : '#ffffff'}; cursor: pointer; transition: all 0.16s;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
          <strong style="font-size: 13.5px;">${escapeHtml(c.item_name)}</strong>
          <div style="display: flex; align-items: center; gap: 6px;">
            ${c.unread_owner > 0 ? `<span class="badge badge-danger" style="padding: 2px 7px;">${c.unread_owner}</span>` : ''}
            <span style="font-size: 11px; color: var(--text-muted);">${formatTime(c.updated_at)}</span>
          </div>
        </div>
        <div style="font-size: 12.5px; color: var(--text-muted); text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">
          ${c.last_message ? escapeHtml(c.last_message) : 'محادثة جديدة'}
        </div>
        ${c.scan_lat && c.scan_lng ? `
          <div style="margin-top: 5px; font-size: 11px; color: var(--primary); display: flex; align-items: center; gap: 4px;">
            <i data-lucide="map-pin" style="width: 12px; height: 12px;"></i><span>موقع جغرافي مرفق</span>
          </div>` : ''}
      </div>
    `).join('');
    refreshIcons(list);
  } catch (err) {
    if (!silent) console.error(err);
  }
}

async function openChat(chatId) {
  activeChatId = Number(chatId);
  renderedDashMsgIds.clear();
  loadConversations(true);

  const messagesBox = document.getElementById('dashChatMessages');
  document.getElementById('dashChatForm').style.display = 'flex';
  messagesBox.innerHTML = '<div style="text-align: center; color: var(--text-muted); margin: auto;">جاري جلب الرسائل...</div>';

  try {
    const data = await window.wagedApi('chat_messages', { chatId: activeChatId });
    document.getElementById('activeChatTitle').textContent = `محادثة: ${data.itemName}`;
    document.getElementById('activeChatSub').textContent = 'تواصل آمن ومجهول مع الزائر';

    const actionsEl = document.getElementById('activeChatActions');
    let actionsHtml = '';
    const scanMapUrl = data.scanLocation ? window.safeMapsUrl(data.scanLocation.lat, data.scanLocation.lng) : '';
    if (scanMapUrl) {
      actionsHtml += `<a href="${scanMapUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-soft btn-sm"><i data-lucide="map-pin"></i><span>موقع المسح</span></a>`;
    }
    actionsHtml += `<button type="button" class="btn btn-outline btn-sm" style="color: var(--danger);" data-action="delete-chat" data-id="${Number(activeChatId)}"><i data-lucide="trash-2"></i><span>حذف</span></button>`;
    actionsEl.innerHTML = actionsHtml;
    refreshIcons(actionsEl);

    renderChatMessages(data.messages || []);
    loadConversations(true);
  } catch (err) {
    console.error(err);
    messagesBox.innerHTML = '<div style="color: var(--danger); text-align: center;">فشل في تحميل المحادثة</div>';
  }
}

async function pollActiveChatMessages() {
  if (!activeChatId) return;
  try {
    const data = await window.wagedApi('chat_messages', { chatId: activeChatId });
    const msgs = data.messages || [];
    let added = false;
    msgs.forEach(msg => {
      if (msg.id && !renderedDashMsgIds.has(Number(msg.id))) {
        appendChatMessage(msg, true);
        added = true;
      }
    });
    if (added) loadConversations(true);
  } catch (e) {}
}

function deleteActiveChat(chatId) {
  askConfirm('حذف المحادثة', 'هل تريد حذف سجل هذه المحادثة نهائياً؟', async () => {
    try {
      await window.wagedApi('chat_delete', { chatId: Number(chatId) });
      activeChatId = null;
      document.getElementById('activeChatTitle').textContent = 'اختر محادثة من القائمة';
      document.getElementById('activeChatSub').textContent = 'تواصل آمن ومجهول';
      document.getElementById('activeChatActions').innerHTML = '';
      document.getElementById('dashChatForm').style.display = 'none';
      document.getElementById('dashChatMessages').innerHTML = '<div style="text-align: center; color: var(--text-muted); margin: auto;">تم حذف المحادثة</div>';
      showToast('تم حذف المحادثة', 'info');
      loadConversations();
    } catch (err) {
      showToast(err.message || 'تعذر حذف المحادثة', 'error');
    }
  });
}

function renderChatMessages(messages) {
  const box = document.getElementById('dashChatMessages');
  if (!messages.length) {
    box.innerHTML = '<div style="text-align: center; color: var(--text-muted); margin: auto;">لا توجد رسائل بعد.</div>';
    return;
  }
  box.innerHTML = '';
  messages.forEach(msg => appendChatMessage(msg, false));
  box.scrollTop = box.scrollHeight;
}

function appendChatMessage(msg, autoScroll = true) {
  const msgId = msg.id ? Number(msg.id) : null;
  if (msgId && renderedDashMsgIds.has(msgId)) return;
  if (msgId) renderedDashMsgIds.add(msgId);

  const box = document.getElementById('dashChatMessages');
  const div = document.createElement('div');

  let bubbleClass = 'msg-system';
  if (msg.sender_type === 'owner') bubbleClass = 'msg-owner';
  else if (msg.sender_type === 'scanner') bubbleClass = 'msg-scanner';

  let locationHtml = '';
  const mapUrl = window.safeMapsUrl(msg.lat, msg.lng);
  if (mapUrl) {
    locationHtml = `
      <div class="msg-location-card">
        <i data-lucide="map-pin" style="width: 14px; height: 14px;"></i>
        <strong>الموقع:</strong>
        <a href="${mapUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration: underline;">عرض على Google Maps</a>
      </div>`;
  }

  div.className = `msg-bubble ${bubbleClass}`;
  div.innerHTML = `<div>${escapeHtml(msg.message)}</div>${locationHtml}<span class="msg-time">${formatTime(msg.created_at)}</span>`;
  box.appendChild(div);
  refreshIcons(div);
  if (autoScroll) box.scrollTop = box.scrollHeight;
}

async function handleDashSendMessage(e) {
  e.preventDefault();
  if (!activeChatId) return;
  const input = document.getElementById('dashChatInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  try {
    const data = await window.wagedApi('chat_send', { chatId: activeChatId, message: text });
    if (data.message) appendChatMessage(data.message, true);
    loadConversations(true);
  } catch (err) {
    showToast(err.message || 'فشل في إرسال الرسالة', 'error');
  }
}

// Create / Edit Item Modal
function selectCategory(cat) {
  document.getElementById('itemCategory').value = cat;
  document.querySelectorAll('#catPicker .cat-option').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.cat === cat);
  });
  updateDefaultMsg();
}

function openCreateModal(presetCat = 'car') {
  if (userEnt && userEnt.maxActiveItems <= 0) {
    showToast('لإنشاء أو تفعيل رموز QR جديدة يرجى الاشتراك في باقة Pro أو Business.', 'warning');
    showDashboardTab('billing');
    return;
  }
  document.getElementById('editItemId').value = '';
  document.getElementById('itemModalTitle').textContent = 'إنشاء رمز QR جديد';
  document.getElementById('itemStatusGroup').style.display = 'none';
  document.getElementById('itemName').value = '';
  document.getElementById('itemReqLocation').checked = true;
  selectCategory(presetCat);
  document.getElementById('createModal').classList.add('active');
  setTimeout(() => document.getElementById('itemName').focus(), 80);
}

function openEditModal(id) {
  const item = userItems.find(i => Number(i.id) === Number(id));
  if (!item) return;

  document.getElementById('editItemId').value = item.id;
  document.getElementById('itemModalTitle').textContent = `تعديل: ${item.name}`;
  document.getElementById('itemStatusGroup').style.display = 'block';
  document.getElementById('itemStatusSelect').value = item.status || 'active';
  document.getElementById('itemName').value = item.name;
  selectCategory(item.category || 'car');
  document.getElementById('itemMessage').value = item.custom_message || '';
  document.getElementById('itemReqLocation').checked = Boolean(item.require_location);
  document.getElementById('createModal').classList.add('active');
}

function closeCreateModal() {
  document.getElementById('createModal').classList.remove('active');
}

function updateDefaultMsg() {
  if (document.getElementById('editItemId').value) return;
  const cat = document.getElementById('itemCategory').value;
  const defaults = {
    car: 'لو السيارة تغلق الطريق أو في أي طارئ، يرجى مراسلتي هنا فوراً وسأتحرك خلال دقيقتين.',
    laptop: 'إذا عثرت على هذا اللابتوب، أرجو مراسلتي عبر هذه الصفحة لتنسيق استلامه ولك جزيل الشكر.',
    bag: 'إذا عثرت على هذه الحقيبة، يرجى التواصل معي هنا بأمان لاستعادتها.',
    keys: 'هذه المفاتيح ملكي، لو وجدتها يرجى مراسلتي هنا وسأكون ممتناً جداً.',
    pet: 'هذا الأليف ملكي وفي حالة العثور عليه أرجو التواصل معي فوراً.',
    other: 'في حالة العثور على هذا الغرض، يرجى التواصل معي هنا بأمان وسرية.'
  };
  document.getElementById('itemMessage').value = defaults[cat] || defaults.other;
}

async function handleSaveItem(e) {
  e.preventDefault();
  const btn = document.getElementById('createItemBtn');
  btn.disabled = true;
  btn.textContent = 'جاري الحفظ...';

  const editId = document.getElementById('editItemId').value;
  const payload = {
    name: document.getElementById('itemName').value,
    category: document.getElementById('itemCategory').value,
    custom_message: document.getElementById('itemMessage').value,
    require_location: document.getElementById('itemReqLocation').checked
  };
  if (editId) {
    payload.id = Number(editId);
    payload.status = document.getElementById('itemStatusSelect').value;
  }

  try {
    await window.wagedApi(editId ? 'items_update' : 'items_create', payload);
    closeCreateModal();
    showToast(editId ? 'تم تحديث الغرض بنجاح' : 'تم إنشاء رمز الـ QR بنجاح', 'success');
    await loadItems();
    await loadSubscription();
  } catch (err) {
    if (err.upgradeRequired) {
      closeCreateModal();
      showDashboardTab('billing');
    }
    showToast(err.message || 'فشل حفظ الغرض', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'حفظ رمز الـ QR';
  }
}

function deleteItem(id) {
  askConfirm('حذف رمز QR', 'سيتم إيقاف هذا الرمز وإخفاؤه من لوحتك (تظل البيانات محفوظة بأمان لدى الإدارة عند الحاجة لاسترجاعها). هل تريد المتابعة؟', async () => {
    try {
      await window.wagedApi('items_delete', { id: Number(id) });
      showToast('تم حذف الرمز وإيقافه بنجاح', 'success');
      await loadItems();
      await loadSubscription();
    } catch (err) {
      showToast(err.message || 'فشل في حذف الغرض', 'error');
    }
  });
}

// ============================================================
// Subscriptions & Billing (InstaPay + Referral Discount)
// ============================================================
async function loadSubscription() {
  try {
    const [plansData, meData] = await Promise.all([
      window.wagedApi('plans_list'),
      window.wagedApi('subscription_me')
    ]);

    allPlans = plansData.plans || [];
    subInfo = meData;
    if (meData.entitlements) userEnt = meData.entitlements;

    document.getElementById('billingCurrentPlanName').textContent = meData.entitlements?.isTrial
      ? `فترة تجريبية — ${meData.currentPlan.name}`
      : meData.currentPlan.name;

    const printsText = meData.usage.maxPrints > 999 ? 'غير محدودة' : `${meData.usage.printsUsed}/${meData.usage.maxPrints}`;
    let usageLine = `الرموز المحفوظة: ${meData.usage.itemsCount} | الطباعة: ${printsText}`;
    if (meData.timing && (meData.timing.isPaid || meData.timing.isTrial)) {
      usageLine += ` — ${meData.timing.remainingLabel}`;
    }
    document.getElementById('billingUsageText').textContent = usageLine;

    const pendingBanner = document.getElementById('pendingPaymentBanner');
    if (meData.pendingRequest) {
      const reqPlan = allPlans.find(p => p.id === meData.pendingRequest.plan_id);
      pendingBanner.style.display = 'flex';
      pendingBanner.innerHTML = `
        <div style="display: flex; align-items: center; gap: 12px;">
          <div class="stat-icon" style="color: var(--warning);"><i data-lucide="clock"></i></div>
          <div>
            <strong style="font-size: 14px;">طلب الترقية إلى (${escapeHtml(reqPlan?.name || meData.pendingRequest.plan_id)}) قيد المراجعة</strong>
            <div style="font-size: 12.5px; color: var(--text-secondary);">
              المبلغ المطلوب: ${escapeHtml(meData.pendingRequest.amount)} ج.م — من حساب (${escapeHtml(meData.pendingRequest.sender_account)}) على الرقم <span class="mono">${escapeHtml(meData.pendingRequest.target_number)}</span>. سيتم التأكد خلال 24 ساعة.
            </div>
          </div>
        </div>
        <span class="badge badge-warning">جاري التحقق</span>
      `;
      refreshIcons(pendingBanner);
    } else {
      pendingBanner.style.display = 'none';
    }

    renderBillingPlans();
    renderBillingHistory(meData.requests || [], meData.invoices || []);
  } catch (err) {
    console.error(err);
  }
}

function renderBillingPlans() {
  const grid = document.getElementById('billingPlansGrid');
  if (!grid || !allPlans.length) return;
  const cycle = document.getElementById('billingCycleSelect').value;
  const currentId = subInfo?.currentPlan?.id || 'free';
  const isTrial = Boolean(subInfo?.entitlements?.isTrial);
  const hasPending = Boolean(subInfo?.pendingRequest);

  grid.innerHTML = allPlans.map(plan => {
    const isCurrent = (plan.id === currentId && !isTrial);
    const price = cycle === 'yearly' ? plan.priceYearly : plan.priceMonthly;
    const periodLabel = cycle === 'yearly' ? '/ سنوياً' : '/ شهرياً';

    let btnHtml = '';
    if (isCurrent) {
      btnHtml = `<button class="btn btn-outline" style="width: 100%; padding: 11px;" disabled>مفعلة حالياً</button>`;
    } else if (plan.id === 'free') {
      btnHtml = `<button onclick="downgradeToFree()" class="btn btn-outline" style="width: 100%; padding: 11px;">العودة للمجانية</button>`;
    } else if (hasPending && subInfo.pendingRequest.plan_id === plan.id) {
      btnHtml = `<button class="btn btn-soft" style="width: 100%; padding: 11px;" disabled>طلبك قيد المراجعة</button>`;
    } else {
      btnHtml = `<button type="button" data-plan-id="${escapeHtml(plan.id)}" class="btn btn-primary" style="width: 100%; padding: 11px;" ${hasPending ? 'disabled' : ''}>الدفع عبر إنستا باي</button>`;
    }

    const lockedHtml = (plan.lockedFeatures && plan.lockedFeatures.length)
      ? `<ul class="plan-locked-list">${plan.lockedFeatures.map(f => `<li><i data-lucide="lock" style="color: var(--warning); width: 13px; height: 13px;"></i><span>${escapeHtml(f)}</span></li>`).join('')}</ul>`
      : '';

    return `
      <div class="card pricing-card ${plan.id === 'pro' ? 'featured' : ''}">
        <div>
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <h3 style="font-size: 18px; font-weight: 700;">${escapeHtml(plan.name)}</h3>
            <span class="badge ${isCurrent ? 'badge-success' : 'badge-primary'}">${isCurrent ? 'باقتك الحالية' : escapeHtml(plan.badge)}</span>
          </div>
          <div class="pricing-price">
            ${price === 0 ? 'مجاناً' : `${price} <span style="font-size:15px;">${escapeHtml(plan.currency)}</span>`}
            ${price > 0 ? `<span>${periodLabel}</span>` : ''}
          </div>
          <ul class="pricing-features">
            ${plan.features.map(f => `<li><i data-lucide="check" style="color: var(--accent);"></i><span>${escapeHtml(f)}</span></li>`).join('')}
          </ul>
          ${lockedHtml}
        </div>
        ${btnHtml}
      </div>
    `;
  }).join('');
  refreshIcons(grid);
}

function updateIpAmountDisplay() {
  const planId = document.getElementById('ipPlanId').value;
  const plan = allPlans.find(p => p.id === planId);
  if (!plan) return;
  const cycle = document.getElementById('ipBillingCycle').value;
  const orig = cycle === 'yearly' ? plan.priceYearly : plan.priceMonthly;
  const discPct = Math.max(0, Math.min(80, activeIpDiscount || 0));
  const finalAmt = Math.round(orig * (1 - discPct / 100));

  document.getElementById('ipAmount').textContent = `${finalAmt} ${plan.currency}`;
  const dRow = document.getElementById('ipDiscountRow');
  if (discPct > 0) {
    dRow.style.display = 'flex';
    document.getElementById('ipDiscountVal').textContent = `-${discPct}% (بدلاً من ${orig} ${plan.currency})`;
  } else {
    dRow.style.display = 'none';
  }
}

function openInstapayModal(planId) {
  const plan = allPlans.find(p => p.id === planId);
  if (!plan) return;
  const cycle = document.getElementById('billingCycleSelect').value;
  const cycleLabel = cycle === 'yearly' ? 'سنوياً' : 'شهرياً';
  const targetNum = subInfo?.paymentConfig?.targetNumber || '01557527365';

  document.getElementById('ipPlanId').value = plan.id;
  document.getElementById('ipBillingCycle').value = cycle;
  document.getElementById('ipPlanName').textContent = `${plan.name} (${cycleLabel})`;
  document.getElementById('ipTargetNumber').textContent = targetNum;
  document.getElementById('ipSenderAccount').value = currentUser?.phone || '';
  document.getElementById('ipReferenceNote').value = '';
  document.getElementById('ipRefMsg').style.display = 'none';

  const pendingDisc = subInfo?.pendingDiscount;
  if (pendingDisc) {
    activeIpDiscount = pendingDisc.discountPercent;
    document.getElementById('ipReferralCode').value = pendingDisc.code;
    document.getElementById('ipReferralCode').disabled = true;
    document.getElementById('ipRefMsg').style.display = 'block';
    document.getElementById('ipRefMsg').style.color = 'var(--accent)';
    document.getElementById('ipRefMsg').textContent = `تم تطبيق خصم كود الإحالة (${pendingDisc.code}) تلقائياً!`;
  } else {
    activeIpDiscount = 0;
    document.getElementById('ipReferralCode').value = '';
    document.getElementById('ipReferralCode').disabled = false;
  }

  updateIpAmountDisplay();
  document.getElementById('instapayModal').classList.add('active');
  refreshIcons(document.getElementById('instapayModal'));
}

async function applyIpReferral() {
  const inp = document.getElementById('ipReferralCode');
  const msg = document.getElementById('ipRefMsg');
  const code = inp.value.trim().toUpperCase();
  if (!code) { activeIpDiscount = 0; updateIpAmountDisplay(); msg.style.display = 'none'; return; }
  msg.style.display = 'block';
  msg.style.color = 'var(--text-muted)';
  msg.textContent = 'جاري التحقق...';
  try {
    const res = await window.wagedApi('referral_validate', { code });
    activeIpDiscount = res.discountPercent || 0;
    msg.style.color = 'var(--accent)';
    msg.textContent = `كود صالح! تم تطبيق خصم ${res.discountPercent}% (يتم التحقق النهائي من السيرفر).`;
    updateIpAmountDisplay();
  } catch (err) {
    activeIpDiscount = 0;
    msg.style.color = 'var(--danger)';
    msg.textContent = err.message || 'كود غير صالح';
    updateIpAmountDisplay();
  }
}

function closeInstapayModal() {
  document.getElementById('instapayModal').classList.remove('active');
}

function copyInstapayNumber() {
  const num = document.getElementById('ipTargetNumber').textContent.trim();
  navigator.clipboard.writeText(num).then(() => {
    showToast(`تم نسخ رقم إنستا باي: ${num}`, 'success');
  });
}

async function handleSubmitInstapay(e) {
  e.preventDefault();
  const btn = document.getElementById('ipSubmitBtn');
  btn.disabled = true;

  const payload = {
    planId: document.getElementById('ipPlanId').value,
    billingCycle: document.getElementById('ipBillingCycle').value,
    senderAccount: document.getElementById('ipSenderAccount').value.trim(),
    referenceNote: document.getElementById('ipReferenceNote').value.trim(),
    referralCode: document.getElementById('ipReferralCode').value.trim().toUpperCase()
  };

  try {
    const data = await window.wagedApi('subscription_request', payload);
    closeInstapayModal();
    showToast(data.message, 'success');
    await loadSubscription();
  } catch (err) {
    showToast(err.message || 'تعذر إرسال الطلب', 'error');
  } finally {
    btn.disabled = false;
  }
}

function downgradeToFree() {
  askConfirm('العودة للباقة المجانية', 'عند العودة للمجانية ستتوقف رموزك مؤقتاً مع حفظها كاملة لحين اشتراكك مجدداً. هل تريد المتابعة؟', async () => {
    try {
      const data = await window.wagedApi('subscription_downgrade');
      showToast(data.message, 'info');
      await loadUserData();
      await loadSubscription();
      await loadItems();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function renderBillingHistory(requests, invoices) {
  const box = document.getElementById('invoicesList');
  if (!requests.length && !invoices.length) {
    box.innerHTML = 'لا توجد طلبات تفعيل أو فواتير مسجلة حتى الآن.';
    return;
  }
  const statusMeta = {
    pending: { cls: 'badge-warning', label: 'قيد المراجعة (خلال 24 ساعة)' },
    approved: { cls: 'badge-success', label: 'تم التفعيل' },
    rejected: { cls: 'badge-danger', label: 'مرفوض' }
  };
  box.innerHTML = `<div style="display: flex; flex-direction: column; gap: 10px;">
    ${requests.map(r => {
      const st = statusMeta[r.status] || statusMeta.pending;
      return `
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; background: var(--bg-subtle); border-radius: 10px; border: 1px solid var(--card-border); flex-wrap: wrap; gap: 8px;">
          <div>
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <strong>طلب #${r.id}</strong>
              <span class="badge badge-primary">${escapeHtml(String(r.plan_id || '').toUpperCase())}</span>
              <span class="badge ${st.cls}">${st.label}</span>
              ${r.referral_code ? `<span class="badge badge-neutral">كود ${escapeHtml(r.referral_code)} (-${Number(r.discount_percent) || 0}%)</span>` : ''}
            </div>
            <div style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">إنستا باي من: <span class="mono">${escapeHtml(r.sender_account)}</span> — ${new Date(r.created_at).toLocaleString('ar-EG')}</div>
            ${r.admin_note ? `<div style="font-size: 12px; color: var(--text-secondary); margin-top: 3px;">ملاحظة الإدارة: ${escapeHtml(r.admin_note)}</div>` : ''}
          </div>
          <div style="font-weight: 700; color: var(--text-main);">${escapeHtml(r.amount)} ${escapeHtml(r.currency || 'EGP')} (${r.billing_cycle === 'yearly' ? 'سنوي' : 'شهري'})</div>
        </div>`;
    }).join('')}
  </div>`;
}

// Settings Handlers
async function handleUpdateProfile(e) {
  e.preventDefault();
  const name = document.getElementById('settingsName').value.trim();
  const phone = document.getElementById('settingsPhone').value.trim();
  try {
    const data = await window.wagedApi('auth_update_profile', { name, phone });
    showToast(data.message, 'success');
    await loadUserData();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleChangePassword(e) {
  e.preventDefault();
  const currentPassword = document.getElementById('currentPassInput').value;
  const newPassword = document.getElementById('newPassInput').value;
  try {
    const data = await window.wagedApi('auth_change_password', { currentPassword, newPassword });
    showToast(data.message, 'success');
    e.target.reset();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// Telegram BotFather Code-Link Modal
function openTgModal() {
  if (!(userEnt && userEnt.telegramAlerts)) {
    showToast('بوت تليجرام متاح في الباقات المدفوعة فقط.', 'warning');
    showDashboardTab('billing');
    return;
  }
  document.getElementById('tgLinkCodeInput').value = '';
  document.getElementById('tgModal').classList.add('active');
}
function closeTgModal() {
  document.getElementById('tgModal').classList.remove('active');
}

async function handleLinkTgCode(e) {
  e.preventDefault();
  const btn = document.getElementById('tgLinkSubmitBtn');
  btn.disabled = true;
  const code = document.getElementById('tgLinkCodeInput').value.trim().toUpperCase();
  try {
    const data = await window.wagedApi('auth_link_telegram_code', { code });
    closeTgModal();
    await loadUserData();
    showToast(data.message || 'تم ربط بوت تليجرام بنجاح!', 'success');
  } catch (err) {
    if (err.upgradeRequired) { closeTgModal(); showDashboardTab('billing'); }
    showToast(err.message || 'فشل ربط الكود', 'error');
  } finally {
    btn.disabled = false;
  }
}

function unlinkTelegram() {
  askConfirm('إلغاء ربط تليجرام', 'لن تصلك تنبيهات فورية على تليجرام عند مسح رموزك. هل تريد المتابعة؟', async () => {
    try {
      await window.wagedApi('auth_unlink_telegram');
      showToast('تم إلغاء ربط تليجرام', 'info');
      await loadUserData();
    } catch (err) {
      showToast(err.message || 'تعذر إلغاء الربط', 'error');
    }
  });
}

// Scans Modal
async function viewScans(itemId, itemName) {
  document.getElementById('scansModalTitle').textContent = `سجل مسح: ${itemName}`;
  const content = document.getElementById('scansModalContent');
  content.innerHTML = 'جاري التحميل...';
  document.getElementById('scansModal').classList.add('active');

  try {
    const data = await window.wagedApi('items_scans', { id: Number(itemId) });
    const scans = data.scans || [];

    if (scans.length === 0) {
      content.innerHTML = '<div style="text-align: center; padding: 30px; color: var(--text-muted);">لم يتم مسح هذا الرمز حتى الآن.</div>';
      return;
    }

    content.innerHTML = `<div style="display: flex; flex-direction: column; gap: 10px;">
      ${scans.map(s => {
        let mapHtml = '<span style="color: var(--text-muted); font-size: 12px;">بدون إحداثيات</span>';
        const url = window.safeMapsUrl(s.latitude, s.longitude);
        if (url) {
          const lat = Number(s.latitude);
          const lng = Number(s.longitude);
          mapHtml = `<a href="${url}" target="_blank" rel="noopener noreferrer" class="btn btn-soft btn-sm" style="font-size: 12px; padding: 5px 12px;"><i data-lucide="map-pin"></i><span>الخريطة (${lat.toFixed(4)}, ${lng.toFixed(4)})</span></a>`;
        }
        return `
          <div style="padding: 12px 14px; background: var(--bg-subtle); border: 1px solid var(--card-border); border-radius: var(--radius-sm); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
            <div>
              <div style="font-weight: 600; font-size: 13.5px;">مسح رمز QR</div>
              <div style="font-size: 12px; color: var(--text-muted);">${new Date(s.created_at).toLocaleString('ar-EG')}</div>
            </div>
            <div>${mapHtml}</div>
          </div>`;
      }).join('')}
    </div>`;
    refreshIcons(content);
  } catch (err) {
    content.innerHTML = '<div style="color: var(--danger);">فشل في جلب السجل</div>';
  }
}
function closeScansModal() {
  document.getElementById('scansModal').classList.remove('active');
}

function copyScanLink(url) {
  navigator.clipboard.writeText(url).then(() => {
    showToast('تم نسخ رابط المسح بنجاح', 'success');
  });
}

async function handleLogout() {
  stopSmartPolling();
  try {
    if (window.getWagedToken()) {
      await window.wagedApi('auth_logout');
    }
  } catch (e) {}
  window.setWagedToken('');
  try { localStorage.removeItem('waged_user'); } catch (e) {}
  window.location.href = 'login.html';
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

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
}
