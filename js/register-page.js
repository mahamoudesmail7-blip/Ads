// register-page.js — page controller for register.html. Client-side
// validation mirrors backend/src/routes/auth.js's registerSchema so most
// mistakes are caught before a round-trip, but the backend re-validates
// everything regardless (never trust the client). On success, the account
// is PENDING — this page shows that message in place, it never redirects
// into the app or sets any session.
import { mountThemeToggle } from './theme.js';

let setupMode = false; let mtMode = false; let inviteMode = false; const inviteParam = new URLSearchParams(location.search).get('invite') || ''; const joinCode = new URLSearchParams(location.search).get('join') || '';
async function init() {
  mountThemeToggle();
  document.getElementById('btnRegister').onclick = submit;
  // a brand-new EMPTY installation: the first account becomes the owner (the backend enforces this; the page only explains it)
  try {
    const st = await (await fetch('/api/auth/bootstrap-status', { credentials: 'include' })).json();
    if (st && st.multiTenant) {
      mtMode = true;
      if (joinCode) {
        document.getElementById('regTitle').textContent = 'الانضمام لفريق شركتك';
        document.getElementById('setupBanner').textContent = '👥 بتنضم لفريق شركة موجودة. طلبك هيروح لصاحب الشركة وهيتفعّل أول ما يوافق ويحدد صلاحياتك.';
        document.getElementById('btnRegister').textContent = 'إرسال طلب الانضمام';
      } else {
        document.getElementById('regTitle').textContent = 'إنشاء مساحة عمل لشركتك';
        document.getElementById('setupBanner').textContent = '🚀 اعمل حسابك، وبعدها اربط حساباتك في خطوات سهلة وابدأ شغلك. كل بياناتك خاصة بيك إنت بس.';
        document.getElementById('companyField').style.display = 'block';
        if (st.signupMode === 'invite') { inviteMode = true; document.getElementById('inviteField').style.display = 'block'; document.getElementById('fInvite').value = inviteParam; }
        document.getElementById('btnRegister').textContent = 'إنشاء الحساب والبدء';
      }
      document.getElementById('setupBanner').style.display = 'block';
    } else if (st && st.needsSetup) {
      setupMode = true;
      document.getElementById('regTitle').textContent = 'إعداد النظام — إنشاء حساب المالك';
      document.getElementById('setupBanner').style.display = 'block';
      document.getElementById('btnRegister').textContent = 'إنشاء حساب المالك والدخول';
      if (st.setupCodeRequired) document.getElementById('setupCodeField').style.display = 'block';
    }
  } catch { /* backend unreachable — the form still works, submit() surfaces the real error */ }
}

function validate({ name, email, password, confirmPassword, dob }) {
  if (!name) return 'الاسم مطلوب.';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'صيغة البريد الإلكتروني غير صحيحة.';
  if (mtMode && !joinCode && (!document.getElementById('fCompany').value.trim() || document.getElementById('fCompany').value.trim().length < 2)) return 'اكتب اسم الشركة.';
  if (inviteMode && !joinCode && !(document.getElementById('fInvite').value || '').trim()) return 'كود الدعوة مطلوب.';
  if (!dob) return 'تاريخ الميلاد مطلوب.';
  if (new Date(dob).getTime() > Date.now()) return 'تاريخ الميلاد مينفعش يكون في المستقبل.';
  if (!password || password.length < 8) return 'كلمة المرور لازم تكون 8 أحرف على الأقل.';
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) return 'كلمة المرور لازم تحتوي على حرف ورقم على الأقل.';
  if (password !== confirmPassword) return 'كلمة المرور وتأكيدها مش متطابقين.';
  return null;
}

async function submit() {
  const fields = {
    name: document.getElementById('fName').value.trim(),
    email: document.getElementById('fEmail').value.trim(),
    dob: document.getElementById('fDob').value,
    password: document.getElementById('fPassword').value,
    confirmPassword: document.getElementById('fConfirmPassword').value,
  };

  const errEl = document.getElementById('registerError');
  errEl.style.display = 'none';

  const clientError = validate(fields);
  if (clientError) {
    errEl.textContent = clientError;
    errEl.style.display = 'block';
    return;
  }

  const btn = document.getElementById('btnRegister');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: fields.name,
        email: fields.email,
        password: fields.password,
        confirmPassword: fields.confirmPassword,
        date_of_birth: fields.dob,
        setupCode: setupMode ? (document.getElementById('fSetupCode').value || '').trim() : undefined,
        website: (document.getElementById('fWebsite') || {}).value || '', // hidden honeypot: real people leave it empty
        inviteCode: inviteMode ? (document.getElementById('fInvite').value || '').trim() : undefined,
        companyName: mtMode && !joinCode ? (document.getElementById('fCompany').value || '').trim() : undefined,
        joinCode: mtMode && joinCode ? joinCode : undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      errEl.textContent = data.message || (res.status === 429 ? 'محاولات كتير — استنى 10 دقايق وجرّب تاني. (السيرفر شغال)' : `حصل خطأ (${res.status}).`);
      errEl.style.display = 'block';
      btn.disabled = false;
      return;
    }
    if (data.redirect === 'connect.html') { location.href = 'connect.html'; return; } // a new company: straight to the guided connect page (full screen)
    if (data.owner) { location.href = data.redirect ? `app.html#/${data.redirect}` : 'app.html'; return; } // first-run owner: already signed in
    document.getElementById('registerForm').style.display = 'none';
    document.getElementById('pendingMessage').textContent = data.message;
    if (data.verify) { // e-mail verification step: nothing exists yet; offer a re-send
      const box = document.getElementById('resendBox'); box.style.display = 'block'; document.getElementById('pendingNotice').querySelector('div').textContent = '✉️';
      document.getElementById('btnResend').onclick = async () => { const m = document.getElementById('resendMsg'); try { const r = await fetch('/api/auth/resend-verification', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: fields.email }) }); const j = await r.json().catch(() => ({})); m.textContent = j.message || 'تم'; } catch { m.textContent = 'مقدرتش أوصل للسيرفر.'; } };
    }
    document.getElementById('pendingNotice').style.display = 'block';
  } catch {
    errEl.textContent = 'مقدرش أوصل للسيرفر. اتأكد إن السيرفر شغال.';
    errEl.style.display = 'block';
    btn.disabled = false;
  }
}

init();
