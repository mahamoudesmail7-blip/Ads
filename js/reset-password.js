// reset-password.js — three steps on one page: the e-mail, the 6-digit code that was mailed to it, then the new password twice.
const $ = (id) => document.getElementById(id);
let email = ''; let ticket = ''; // kept in memory only: a reload starts again

function say(text, good) {
  const el = $('message'); el.textContent = text; el.style.display = 'block'; el.classList.toggle('good', !!good);
}

async function send(path, body) {
  try {
    const res = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { say(data.message || (res.status === 429 ? 'محاولات كتير — استنى ربع ساعة وجرّب تاني.' : `حصل خطأ (${res.status}).`), false); return null; }
    return data;
  } catch { say('مقدرش أوصل للسيرفر. جرّب تاني.', false); return null; }
}

function onSubmit(form, handler) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type="submit"]'); btn.disabled = true; $('message').style.display = 'none';
    await handler();
    btn.disabled = false;
  });
}

function step(id) {
  for (const f of ['askForm', 'codeForm', 'newForm']) $(f).hidden = f !== id;
  $(id)?.querySelector('input')?.focus();
}

let wait = null;
function holdResend(seconds = 60) {
  const b = $('btnResend'); let left = seconds; clearInterval(wait);
  const paint = () => { b.disabled = left > 0; b.textContent = left > 0 ? `ابعت كود تاني بعد ${left} ثانية` : 'ابعت كود تاني'; if (left-- <= 0) clearInterval(wait); };
  paint(); wait = setInterval(paint, 1000);
}

async function askCode() {
  const data = await send('/api/auth/forgot-password', { email });
  if (!data) return false;
  $('sentTo').textContent = email; $('fCode').value = ''; step('codeForm'); say(data.message, true); holdResend();
  return true;
}

step('askForm');

onSubmit($('askForm'), async () => {
  email = $('fEmail').value.trim();
  if (!email) { say('اكتب الإيميل الأول.', false); return; }
  await askCode();
});

$('btnResend').addEventListener('click', async () => { $('message').style.display = 'none'; await askCode(); });
$('fCode').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/[^0-9٠-٩]/g, ''); });

onSubmit($('codeForm'), async () => {
  const data = await send('/api/auth/verify-code', { email, code: $('fCode').value });
  if (data) { ticket = data.token; step('newForm'); }
});

onSubmit($('newForm'), async () => {
  const password = $('fPassword').value; const confirmPassword = $('fConfirm').value;
  const data = await send('/api/auth/reset-password', { token: ticket, password, confirmPassword });
  if (data) { step(null); say(data.message, true); }
});
