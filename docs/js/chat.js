let itemInfo = null;
let currentChatId = null;
let userSessionId = null;
let userCoords = null;
let renderedMessageIds = new Set();
let pollTimer = null;

const params = new URLSearchParams(window.location.search);
const publicCode = params.get('code');

function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

document.addEventListener('DOMContentLoaded', async () => {
  if (!publicCode) {
    document.getElementById('itemHeaderTitle').textContent = 'رمز غير صالح';
    document.getElementById('chatMessages').innerHTML = '<div style="color: var(--danger); text-align: center; margin: auto;">لم يتم تحديد رمز QR صالح.</div>';
    return;
  }

  const sessionKey = `waged_session_${publicCode}`;
  userSessionId = localStorage.getItem(sessionKey);
  if (!userSessionId) {
    userSessionId = 'sess_' + Math.random().toString(36).substring(2, 15) + Date.now();
    localStorage.setItem(sessionKey, userSessionId);
  }

  await fetchItemInfo();
});

async function fetchItemInfo() {
  try {
    itemInfo = await window.wagedApi('scan_info', { code: publicCode });

    document.getElementById('itemHeaderTitle').textContent = itemInfo.name;
    const catIcons = { car: 'car', laptop: 'laptop', bag: 'briefcase', keys: 'key-round', pet: 'tag', other: 'package' };
    const avatar = document.getElementById('itemAvatar');
    avatar.innerHTML = `<i data-lucide="${catIcons[itemInfo.category] || 'package'}"></i>`;
    refreshIcons(avatar);

    if (itemInfo.status === 'lost') document.getElementById('lostBanner').style.display = 'flex';
    if (itemInfo.custom_message) {
      document.getElementById('ownerMsgText').textContent = itemInfo.custom_message;
      document.getElementById('ownerMsgCard').style.display = 'block';
    }
    if (itemInfo.require_location) {
      document.getElementById('shareLocationBtn').style.display = 'inline-flex';
    }

    renderQuickReplies(itemInfo.category);
    await recordScanAndStartChat();
  } catch (err) {
    document.getElementById('itemHeaderTitle').textContent = 'تنبيه';
    document.getElementById('chatMessages').innerHTML = `<div style="color: var(--danger); text-align: center; margin: auto;">${escapeHtml(err.message)}</div>`;
  }
}

function renderQuickReplies(cat) {
  const container = document.getElementById('quickReplies');
  let replies = [];
  if (cat === 'car') {
    replies = ['سيارتك تغلق الطريق، أرجو التحريك', 'أنا متواجد عند السيارة الآن', 'يرجى التواصل للأهمية', 'شكراً لتعاونك'];
  } else if (cat === 'laptop' || cat === 'bag' || cat === 'keys') {
    replies = ['وجدت الغرض وهو في أمان معي', 'أنا متواجد في نفس المكان الآن', 'كيف يمكنني تسليمه لك؟'];
  } else {
    replies = ['مرحباً، قمت بمسح رمز الـ QR الخاص بك', 'أرجو التواصل معي للأهمية', 'أنا في موقع الغرض الآن'];
  }
  container.innerHTML = replies.map(r => `<button type="button" class="quick-chip" data-text="${escapeHtml(r)}">${escapeHtml(r)}</button>`).join('');
  container.querySelectorAll('.quick-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById('messageInput').value = btn.dataset.text;
      document.getElementById('chatForm').dispatchEvent(new Event('submit'));
    });
  });
}

async function sendLiveLocationPin() {
  const btn = document.getElementById('shareLocationBtn');
  if (!navigator.geolocation || !currentChatId) {
    showToast('تعذر الوصول للموقع الجغرافي في هذا المتصفح', 'error');
    return;
  }
  if (btn) btn.disabled = true;
  showToast('جاري تحديد موقعك لإرساله...', 'info');

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      userCoords = { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy };
      try {
        await window.wagedApi('scan_record', {
          code: publicCode,
          sessionId: userSessionId,
          latitude: userCoords.latitude,
          longitude: userCoords.longitude,
          accuracy: userCoords.accuracy
        });
        await window.wagedApi('chat_send', {
          chatId: currentChatId,
          message: 'تم إرسال موقعي الجغرافي الحالي للمساعدة',
          sessionId: userSessionId,
          lat: userCoords.latitude,
          lng: userCoords.longitude
        });
        if (btn) {
          btn.innerHTML = '<i data-lucide="check"></i><span>تم إرسال الموقع</span>';
          btn.className = 'btn btn-soft btn-sm';
          refreshIcons(btn);
        }
        await loadChatMessages(true);
        showToast('تم إرسال موقعك للمالك بنجاح', 'success');
      } catch (err) {
        if (btn) btn.disabled = false;
        showToast(err.message, 'error');
      }
    },
    () => {
      if (btn) btn.disabled = false;
      showToast('يرجى السماح بصلاحية الموقع من المتصفح', 'warning');
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

async function recordScanAndStartChat() {
  document.getElementById('quickReplies').style.display = 'flex';
  document.getElementById('chatForm').style.display = 'flex';
  refreshIcons();

  try {
    const data = await window.wagedApi('scan_record', {
      code: publicCode,
      sessionId: userSessionId
    });
    currentChatId = data.chatId;
    await loadChatMessages(false);
    // Smart Polling every 4 seconds (Apps Script has no WebSockets)
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!document.hidden && currentChatId) loadChatMessages(true);
    }, 4000);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadChatMessages(incremental) {
  try {
    const data = await window.wagedApi('chat_messages', {
      chatId: currentChatId,
      sessionId: userSessionId
    });
    const box = document.getElementById('chatMessages');
    if (!incremental) {
      box.innerHTML = '';
      renderedMessageIds.clear();
    }
    const messages = data.messages || [];
    if (!incremental && messages.length === 0) {
      box.innerHTML = '<div style="text-align: center; color: var(--text-muted); margin: auto;">ابدأ المحادثة الآن بكتابة رسالة أدناه أو اختيار رد سريع.</div>';
      return;
    }
    let added = false;
    messages.forEach(msg => {
      if (!renderedMessageIds.has(Number(msg.id))) {
        appendChatMessage(msg, false);
        added = true;
      }
    });
    if (added || !incremental) box.scrollTop = box.scrollHeight;
  } catch (err) {
    console.error(err);
  }
}

function appendChatMessage(msg, autoScroll = true) {
  const id = Number(msg.id);
  if (id && renderedMessageIds.has(id)) return;
  if (id) renderedMessageIds.add(id);

  const box = document.getElementById('chatMessages');
  const div = document.createElement('div');

  let bubbleClass = 'msg-system';
  if (msg.sender_type === 'scanner') bubbleClass = 'msg-owner';
  else if (msg.sender_type === 'owner') bubbleClass = 'msg-scanner';

  let locationHtml = '';
  if (msg.lat !== '' && msg.lat !== null && msg.lng !== '' && msg.lng !== null) {
    const mapUrl = `https://www.google.com/maps?q=${msg.lat},${msg.lng}`;
    locationHtml = `
      <div class="msg-location-card">
        <i data-lucide="map-pin" style="width: 14px; height: 14px;"></i>
        <strong>الموقع:</strong>
        <a href="${mapUrl}" target="_blank" rel="noopener" style="text-decoration: underline; margin-right: 4px;">فتح الخريطة</a>
      </div>`;
  }

  div.className = `msg-bubble ${bubbleClass}`;
  div.innerHTML = `<div>${escapeHtml(msg.message)}</div>${locationHtml}<span class="msg-time">${formatTime(msg.created_at)}</span>`;
  box.appendChild(div);
  refreshIcons(div);
  if (autoScroll) box.scrollTop = box.scrollHeight;
}

async function handleSendMessage(e) {
  e.preventDefault();
  const input = document.getElementById('messageInput');
  const text = input.value.trim();
  if (!text || !currentChatId) return;
  input.value = '';
  try {
    const res = await window.wagedApi('chat_send', {
      chatId: currentChatId,
      message: text,
      sessionId: userSessionId,
      lat: userCoords ? userCoords.latitude : '',
      lng: userCoords ? userCoords.longitude : ''
    });
    if (res.message) appendChatMessage(res.message, true);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function escapeHtml(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function formatTime(iso) { if (!iso) return ''; const d = new Date(iso); return isNaN(d.getTime()) ? '' : d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }); }
