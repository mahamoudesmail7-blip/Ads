// setup-reminder.js — a bar at the top of the app for a new customer who has not linked Meta / the store yet: what is left, and one button back to connect.html.
// Only for the owner of a customer workspace (never the single-company installation or the platform owner's workspace). It goes away by itself once both are linked.
import { api } from './api-client.js';

export function startSetupReminder(user) {
  if (!user?.workspace || user.workspace.isOwnerWorkspace || !user.is_owner) return;
  const stage = document.getElementById('shStage');
  const bar = document.createElement('div');
  bar.className = 'sh-setup'; bar.hidden = true; bar.setAttribute('role', 'status');
  bar.innerHTML = '<span class="sh-setup-text"></span><a class="sh-setup-go" href="connect.html">كمّل ربط حساباتك</a>';
  stage.parentNode.insertBefore(bar, stage);
  let last = 0; let done = false;
  async function check() {
    if (done || Date.now() - last < 4000) return;
    last = Date.now();
    try {
      const [meta, overview] = await Promise.all([api.get('/api/meta/status'), api.get('/api/workspace/overview')]);
      const left = [];
      if (!meta?.selectedAdAccount) left.push('إعلانات Meta');
      if (overview?.connections?.easyorders?.state !== 'CONNECTED') left.push('متجر Easy Orders');
      done = !left.length;
      bar.hidden = done;
      bar.querySelector('.sh-setup-text').textContent = `⚠️ لسه فاضل تربط: ${left.join(' و')} — من غيرها السيستم هيفضل فاضي.`;
    } catch { /* a reminder only: never gets in the way */ }
  }
  check();
  document.getElementById('shFrame').addEventListener('load', check); // moving between pages re-checks, so it disappears after linking
}
