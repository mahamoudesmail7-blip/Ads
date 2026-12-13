// «تغيير كلمة السر» (from the sidebar). Saving signs out every OTHER device that is on this account; this one stays in.
import { api } from './api-client.js';
import { toast } from './ui-common.js';

export function openPasswordModal() {
  if (document.getElementById('pwModal')) return;
  const overlay = document.createElement('div');
  overlay.className = 'confirm-modal-overlay'; overlay.id = 'pwModal';
  const field = (id, label, auto) => `<div class="field" style="margin-bottom:10px;"><label for="${id}">${label}</label><input type="password" id="${id}" class="ltr" autocomplete="${auto}" /></div>`;
  overlay.innerHTML = `
    <form class="card confirm-modal-card" novalidate>
      <div class="section-title" style="margin-top:0;">تغيير كلمة السر</div>
      <p class="muted" style="margin:0 0 14px;">بعد الحفظ، أي جهاز تاني فاتح على حسابك هيخرج. الجهاز ده هيفضل داخل.</p>
      ${field('pwCurrent', 'كلمة السر الحالية', 'current-password')}
      ${field('pwNew', 'كلمة السر الجديدة', 'new-password')}
      ${field('pwConfirm', 'اكتب الجديدة تاني', 'new-password')}
      <div id="pwError" role="alert" style="display:none; color:var(--red, #e5484d); margin-bottom:10px;"></div>
      <div class="toolbar" style="justify-content:flex-end;">
        <button type="button" class="btn secondary" data-action="cancel">إلغاء</button>
        <button type="submit" class="btn">احفظ</button>
      </div>
    </form>`;
  document.body.appendChild(overlay);
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  function onKey(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', onKey);
  overlay.querySelector('[data-action="cancel"]').onclick = close;
  const value = (id) => overlay.querySelector('#' + id).value;
  overlay.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = overlay.querySelector('[type="submit"]'); const error = overlay.querySelector('#pwError');
    btn.disabled = true; error.style.display = 'none';
    try {
      const r = await api.post('/api/auth/change-password', { current_password: value('pwCurrent'), password: value('pwNew'), confirmPassword: value('pwConfirm') });
      close(); toast(r.message);
    } catch (err) { error.textContent = err.message; error.style.display = 'block'; btn.disabled = false; }
  });
  overlay.querySelector('#pwCurrent').focus();
}
