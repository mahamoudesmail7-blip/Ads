// reset-password.js — one page, two steps: ask for the link (no token), or set the new password (the link from the e-mail carries the token in the #fragment, which the server never logs).
const $ = (id) => document.getElementById(id);
const token = new URLSearchParams(location.hash.slice(1)).get('token');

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
    const btn = form.querySelector('button'); btn.disabled = true; $('message').style.display = 'none';
    const done = await handler();
    if (done) form.hidden = true; else btn.disabled = false;
  });
}

$(token ? 'newForm' : 'askForm').hidden = false;

onSubmit($('askForm'), async () => {
  const email = $('fEmail').value.trim();
  if (!email) { say('اكتب الإيميل الأول.', false); return false; }
  const data = await send('/api/auth/forgot-password', { email });
  if (data) say(data.message, true);
  return !!data;
});

onSubmit($('newForm'), async () => {
  const password = $('fPassword').value; const confirmPassword = $('fConfirm').value;
  const data = await send('/api/auth/reset-password', { token, password, confirmPassword });
  if (data) { history.replaceState(null, '', location.pathname); say(data.message, true); }
  return !!data;
});
