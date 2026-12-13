// Bulk Scale — the owner ticks several «جاهزة للاسكيل» campaigns, enters the budget / details once, approves once, and the system scales them ONE BY ONE
// (the first now, each next one `gapSeconds` after the previous started). It is only a sequencer around the EXISTING executeScale: every campaign still goes
// through the same validation, the same clone engine, the same decision row and the same «PAUSED + proof» verification as a single scale. Nothing new is
// written to Meta here and the single-scale flow is untouched.
//
// The queue lives in server memory (a status poll survives closing the tab; a server restart drops the campaigns that have not started yet — the ones already
// done are real and recorded in ambScaleDecision). A failure of one campaign never stops the others.
import crypto from 'node:crypto';
import { classifyScaleError } from './scaleErrors.js';
import { TenantMap } from '../../tenancy/tenantCollections.js';

export const MAX_ITEMS = 15;
// A scale itself is ~10–20 s of Meta calls (measured on this system's last 12 days); the old 60 s default gap (2 min in the screen) was ~90% idle time. Fast by default, still stoppable: the sequencer stops by itself on a Meta rate limit.
export const MIN_GAP_S = 5;
export const DEFAULT_GAP_S = 60; // «آمن 1 د»: Meta's per-ad-account call quota is what limits a day of scaling, not our speed — 15 s between campaigns used it up and parked the next scale behind an hour-long block
export const MAX_GAP_S = 900;
/** How long ONE campaign may take to clone before the bulk gives up waiting on it (the single scale waits 2 minutes — too short for a product with many ads / videos). */
export const WAIT_PER_CAMPAIGN_MS = 5 * 60_000;
/** …counted from when the clone STARTS. A campaign whose clone is still QUEUED behind another batch (the clone chain runs one batch at a time — other accounts' bulks included) may wait this long for its turn before the bulk gives up. */
export const WAIT_IN_QUEUE_MS = 40 * 60_000;

const batches = new TenantMap(); // id -> batch
/** The key of the ad account a bulk scale builds inside (null = the connected account). Every account runs its OWN batch: Ahmed Samy's keeps going while Hady's starts. */
export const accountKeyOf = (adAccountId) => (adAccountId ? String(adAccountId) : 'PRIMARY');
const runningOf = (key) => [...batches.values()].find((x) => x.status === 'RUNNING' && x.accountKey === key) || null;

/** Meta's temporary per-ad-account throttle (#4 / #17 / #32 / #613 / #80004 …). Once it is hit, every next campaign would hit it too — the bulk stops instead of hammering. */
export const META_THROTTLE_RE = /request limit reached|rate limit|too many (api )?calls|\(#(?:4|17|32|613|80000|80003|80004)\)/i;
export const WAIT_STOP_MSG = 'اتوقف الاسكيل المجمّع تلقائيًا: كلون الكامبين اللي قبله لسه شغال على ميتا (غالبًا حد طلبات). ماابتدأش اللي بعده عشان ما يتراكمش. الكلون بيكمل لوحده — راجع «استنساخ وجدولة» وأعد اللي ماتعملش بعد ما يخلص.';
/** The Emergency Stop / the deployment write lock refuse EVERY write: the rest of the batch would fail the same way, so the bulk stops at the first one. */
export const WRITE_BLOCKED_RE = /إيقاف الطوارئ مفعّل|كتابة Meta مقفولة|META_WRITE_BLOCKED/i;
export const WRITE_BLOCKED_STOP_MSG = 'اتوقف الاسكيل المجمّع: إيقاف الطوارئ (أو قفل كتابة Meta) شغّال، فمفيش أي كتابة على ميتا. ماابتدأش اللي بعده. ألغي الإيقاف من AI Operator وأعد الاسكيل.';
export const WAIT_TIMEOUT_RE = /انتهت مهلة الانتظار|المهلة والـ job لسه/;
export const RATE_LIMIT_STOP_MSG = 'اتوقف الاسكيل المجمّع تلقائيًا: ميتا حاطّة حد مؤقت على الحساب الإعلاني (طلبات كتير). استنى حوالي ساعة من غير كلونات وأعد اللي ماتعملش.';
function bad(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

/** Validate + normalise one item exactly like executeScale will need it (so an obviously broken campaign is rejected BEFORE anything starts). */
export function normaliseItem(raw, i) {
  const label = raw?.label ? String(raw.label).slice(0, 120) : String(raw?.sourceCampaignId || `#${i + 1}`);
  const sourceCampaignId = String(raw?.sourceCampaignId || '').trim();
  if (!sourceCampaignId) throw bad(`${label}: sourceCampaignId مطلوب.`);
  if (raw.budgetMode === 'ABO') {
    const adSets = (Array.isArray(raw.adSets) ? raw.adSets : []).map((s) => ({ dailyBudgetEgp: num(s?.dailyBudgetEgp), selectedAdIds: [...new Set((s?.selectedAdIds || []).map(String).filter(Boolean))] }));
    if (!adSets.length) throw bad(`${label}: لازم مجموعة إعلانية واحدة على الأقل.`);
    if (adSets.some((s) => !(s.dailyBudgetEgp > 0))) throw bad(`${label}: الميزانية اليومية لازم تكون أكبر من صفر.`);
    if (adSets.some((s) => !s.selectedAdIds.length)) throw bad(`${label}: اختر إعلانًا واحدًا على الأقل.`);
    return { sourceCampaignId, label, budgetMode: 'ABO', adSets };
  }
  if (raw.budgetMode === 'CBO') {
    const selectedAdIds = [...new Set((raw.selectedAdIds || []).map(String).filter(Boolean))];
    const campaignBudgetEgp = num(raw.campaignBudgetEgp);
    if (!selectedAdIds.length) throw bad(`${label}: اختر إعلانًا رابحًا واحدًا على الأقل.`);
    if (!(campaignBudgetEgp > 0)) throw bad(`${label}: ميزانية الحملة لازم تكون أكبر من صفر.`);
    return { sourceCampaignId, label, budgetMode: 'CBO', selectedAdIds, campaignBudgetEgp };
  }
  throw bad(`${label}: اختر نوع توزيع الميزانية: CBO أو ABO.`);
}

/** Cairo local "YYYY-MM-DDTHH:MM" → epoch ms (Egypt is UTC+2 / +3 with DST — the real conversion is done by executeScale; this is only the "is it still in the future for the LAST campaign" guard). */
export function validatePlan({ items, startMode, startAt, gapSeconds }, { now = Date.now(), toUtc = null, allowRepeat = false } = {}) { // allowRepeat: a chat order for N copies of one winner (server code only, never from a request body)
  if (!Array.isArray(items) || !items.length) throw bad('اختار كامبين واحد على الأقل للاسكيل.');
  if (items.length > MAX_ITEMS) throw bad(`الحد الأقصى ${MAX_ITEMS} كامبينات في المرة الواحدة.`);
  const ids = items.map((x) => String(x?.sourceCampaignId || ''));
  if (!allowRepeat && new Set(ids).size !== ids.length) throw bad('في كامبين متكرر في الاختيار.');
  const gap = Math.round(num(gapSeconds) || DEFAULT_GAP_S);
  if (gap < MIN_GAP_S || gap > MAX_GAP_S) throw bad(`الفاصل بين الكامبينات لازم بين ${MIN_GAP_S} و ${MAX_GAP_S} ثانية.`);
  const mode = startMode === 'SCHEDULE' ? 'SCHEDULE' : 'RUN_NOW';
  const normalised = items.map(normaliseItem);
  if (mode === 'SCHEDULE') {
    const [dp, tp] = String(startAt || '').split('T');
    const at = toUtc ? toUtc(dp, tp || '00:00') : null;
    if (!at || Number.isNaN(at.getTime())) throw bad('تاريخ/وقت البداية غير صالح.');
    // the LAST campaign is created (items-1)*gap seconds from now + its clone time; leave a 3-minute margin so it never lands in the past
    const lastCreatedAt = now + (normalised.length - 1) * gap * 1000 + 180000;
    if (at.getTime() <= lastCreatedAt) throw bad('وقت البداية قريب جدًا بالنسبة لعدد الكامبينات — اختار وقت أبعد (آخر كامبين بيتنشأ بعد ' + Math.ceil(((normalised.length - 1) * gap) / 60) + ' دقيقة تقريبًا).');
  }
  return { items: normalised, startMode: mode, startAt: mode === 'SCHEDULE' ? String(startAt) : null, gapSeconds: gap };
}

/** The plan of one item as the screen needs it to offer «دبلكيت للاسكيل» (same ads, same money) — nothing secret, nothing that is not already in the request the owner approved. */
export const planOf = (it) => (it.budgetMode === 'ABO' ? { budgetMode: 'ABO', adSets: (it.adSets || []).map((s) => ({ dailyBudgetEgp: s.dailyBudgetEgp, selectedAdIds: s.selectedAdIds })) } : { budgetMode: 'CBO', selectedAdIds: it.selectedAdIds || [], campaignBudgetEgp: it.campaignBudgetEgp });
/**
 * «دبلكيت للاسكيل»: the SAME winners again, as a second scale copy, with the budget type the owner picks (CBO or ABO). Same budget and same ads — only the type of budget changes:
 *   CBO → ABO : ONE ad set with the campaign budget and the same ads      ·      ABO → CBO : ONE campaign budget = the sum of the ad-set budgets, the union of the ads.
 * Returns an item exactly like the ones startBulk accepts (it is validated by normaliseItem there, like any other plan).
 */
export function convertPlanItem(item, mode) {
  const to = mode === 'ABO' ? 'ABO' : mode === 'CBO' ? 'CBO' : null; if (!to) throw bad('اختار CBO أو ABO.');
  const label = String(item?.label || item?.sourceCampaignId || '').slice(0, 110); const base = { sourceCampaignId: String(item?.sourceCampaignId || ''), label: `${label} · دبلكيت` };
  if (!base.sourceCampaignId) throw bad('الكامبين المصدر مش معروف.');
  const from = item.budgetMode === 'ABO' ? 'ABO' : 'CBO';
  if (from === 'CBO' && to === 'CBO') return { ...base, budgetMode: 'CBO', selectedAdIds: [...(item.selectedAdIds || [])], campaignBudgetEgp: item.campaignBudgetEgp };
  if (from === 'ABO' && to === 'ABO') return { ...base, budgetMode: 'ABO', adSets: (item.adSets || []).map((s) => ({ dailyBudgetEgp: s.dailyBudgetEgp, selectedAdIds: [...(s.selectedAdIds || [])] })) };
  if (from === 'CBO') return { ...base, budgetMode: 'ABO', adSets: [{ dailyBudgetEgp: item.campaignBudgetEgp, selectedAdIds: [...(item.selectedAdIds || [])] }] };
  const sets = item.adSets || []; return { ...base, budgetMode: 'CBO', selectedAdIds: [...new Set(sets.flatMap((s) => s.selectedAdIds || []))], campaignBudgetEgp: Math.round(sets.reduce((t, s) => t + (Number(s.dailyBudgetEgp) || 0), 0) * 100) / 100 };
}

export function publicBatch(b) {
  return {
    id: b.id, accountKey: b.accountKey || 'PRIMARY', status: b.status, stopReason: b.stopReason || null, startedAt: b.startedAt, finishedAt: b.finishedAt, gapSeconds: b.gapSeconds, startMode: b.startMode, startAt: b.startAt,
    nextAt: b.nextAt || null,
    items: b.items.map((it) => ({ sourceCampaignId: it.sourceCampaignId, label: it.label, budgetMode: it.budgetMode, status: it.status, startedAt: it.startedAt || null, finishedAt: it.finishedAt || null, error: it.error || null, hint: it.status === 'FAILED' ? classifyScaleError(it.error) : null, result: it.result || null, plan: planOf(it) })),
    counts: {
      total: b.items.length,
      done: b.items.filter((x) => x.status === 'DONE').length,
      failed: b.items.filter((x) => x.status === 'FAILED').length,
      skipped: b.items.filter((x) => x.status === 'CANCELED').length,
    },
  };
}

/** Is ANY bulk scale running right now (any account)? The owner's live alerts use it to stay off Meta's API while a scale needs the quota. */
export const anyBulkRunning = () => [...batches.values()].some((b) => b.status === 'RUNNING');
export function getBatch(id) { const b = batches.get(String(id)); return b ? publicBatch(b) : null; }
/** The batch running on this account right now (null = none). */
export function currentBatch(accountKey = 'PRIMARY') { const r = runningOf(accountKey); return r ? publicBatch(r) : null; }
/** The latest batch of this account — the running one first (null accountKey = latest of any account). */
export function latestBatch(accountKey = null) { let last = null; for (const b of batches.values()) { if (accountKey && (b.accountKey || 'PRIMARY') !== accountKey) continue; if (!last || (b.status === 'RUNNING') > (last.status === 'RUNNING') || (((b.status === 'RUNNING') === (last.status === 'RUNNING')) && b.startedAt > last.startedAt)) last = b; } return last ? publicBatch(last) : null; }

export function cancelBatch(id) {
  const b = batches.get(String(id)); if (!b) throw bad('الطلب مش موجود.', 404);
  if (b.status !== 'RUNNING') return publicBatch(b);
  b.cancel = true;
  if (b.wake) b.wake();
  return publicBatch(b);
}

/**
 * Start a bulk scale. `exec` = executeScale (injected for tests), `sleep(ms, wake)` resolves early when cancelled.
 * Returns immediately with the queued batch; the work continues in the background.
 */
export function startBulk({ items, startMode, startAt, gapSeconds, windowName = 'today', userId, adAccountId = null }, { exec, skip = null, sleep = null, now = () => Date.now(), toUtc = null, allowRepeat = false } = {}) {
  if (typeof exec !== 'function') throw new Error('exec required');
  const accountKey = accountKeyOf(adAccountId);
  if (runningOf(accountKey)) throw bad('في اسكيل مجمّع شغال على الحساب ده دلوقتي — استنى لحد ما يخلص أو وقّفه (الحسابات التانية تقدر تسكيل في نفس الوقت).', 409);
  const plan = validatePlan({ items, startMode, startAt, gapSeconds }, { now: now(), toUtc, allowRepeat });
  const id = crypto.randomBytes(6).toString('hex');
  const b = {
    id, accountKey, status: 'RUNNING', startedAt: now(), finishedAt: null, gapSeconds: plan.gapSeconds, startMode: plan.startMode, startAt: plan.startAt, nextAt: null, cancel: false, wake: null,
    items: plan.items.map((x) => ({ ...x, status: 'QUEUED' })),
  };
  batches.set(id, b);
  // keep memory small: only the last 30 batches (a running one is never dropped)
  if (batches.size > 30) { const old = [...batches.entries()].find(([k, v]) => k !== id && v.status !== 'RUNNING'); if (old) batches.delete(old[0]); }

  const doSleep = sleep || ((ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); b.wake = () => { clearTimeout(t); resolve(); }; }));
  (async () => {
    for (let i = 0; i < b.items.length; i++) {
      const it = b.items[i];
      if (b.cancel) { it.status = 'CANCELED'; continue; }
      const why = skip ? await Promise.resolve(skip(it)).catch(() => null) : null; // asked right before each campaign: it may have been stopped after the batch was planned
      if (why) { it.status = 'CANCELED'; it.error = String(why); it.finishedAt = now(); continue; }
      it.status = 'RUNNING'; it.startedAt = now();
      try {
        const common = { sourceCampaignId: it.sourceCampaignId, budgetMode: it.budgetMode, startMode: b.startMode, startAt: b.startAt, windowName, userId, adAccountId, waitTimeoutMs: WAIT_PER_CAMPAIGN_MS, queueWaitMs: WAIT_IN_QUEUE_MS };
        const r = await exec(it.budgetMode === 'ABO' ? { ...common, adSets: it.adSets } : { ...common, selectedAdIds: it.selectedAdIds, campaignBudgetEgp: it.campaignBudgetEgp });
        it.status = 'DONE'; it.result = { scaleCampaignName: r?.scaleCampaignName || null, adSetsCreated: r?.adSetsCreated ?? null, adsCreated: r?.adsCreated ?? null, decisionId: r?.decisionId ?? null };
      } catch (e) {
        it.status = 'FAILED'; it.error = String(e?.message || e).slice(0, 400);
        if (WRITE_BLOCKED_RE.test(it.error)) { b.stopReason = 'WRITE_BLOCKED'; b.cancel = true; } // the safety switch is ON: nothing can be written, the rest are not even started
        else if (META_THROTTLE_RE.test(it.error)) { b.stopReason = 'RATE_LIMIT'; b.cancel = true; } // the rest are not even started
        else if (WAIT_TIMEOUT_RE.test(it.error)) { b.stopReason = 'WAIT_TIMEOUT'; b.cancel = true; } // a clone still running after 5 min = Meta is slow/throttling: starting the next one would only pile up behind it
      }
      it.finishedAt = now();
      if (i < b.items.length - 1 && !b.cancel) {
        b.nextAt = now() + b.gapSeconds * 1000;
        await doSleep(b.gapSeconds * 1000, true);
        b.nextAt = null;
      }
    }
    if (b.stopReason) for (const it of b.items) if (it.status === 'CANCELED') it.error = b.stopReason === 'WAIT_TIMEOUT' ? WAIT_STOP_MSG : b.stopReason === 'WRITE_BLOCKED' ? WRITE_BLOCKED_STOP_MSG : RATE_LIMIT_STOP_MSG;
    b.status = b.cancel ? 'CANCELED' : 'DONE'; b.finishedAt = now(); b.wake = null;
  })().catch((e) => { b.status = 'FAILED'; b.error = String(e?.message || e); b.finishedAt = now(); });
  return publicBatch(b);
}

/** test helper */
export function _resetForTests() { batches.clear(); }
