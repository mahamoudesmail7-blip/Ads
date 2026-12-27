// Audience breakdown across SEVERAL ad accounts — services/amb/metaAudienceBreakdown.js fetchAudienceBreakdownForCampaigns. Offline: Meta is replaced by an injected fetchOne.
//   node src/scripts/breakdownMultiAccountTest.js
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const { fetchAudienceBreakdownForCampaigns } = await import(pathToFileURL(join(__dirname, '../services/amb/metaAudienceBreakdown.js')).href);
let pass = 0, fail = 0; const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, x); } };
const row = (value, spend, purchases, clicks = 100, impressions = 5000) => ({ value, spend, purchases, clicks, impressions, purchaseValue: purchases * 800, ctr: 0, cpc: 0, cpa: purchases ? spend / purchases : null, reach: null });
const win = { from: '2026-09-29', to: '2026-12-27', label: 'آخر 90 يوم' };
const camps = [{ campaignId: 'c1', adAccountId: 'act_A' }, { campaignId: 'c2', adAccountId: 'act_A' }, { campaignId: 'c3', adAccountId: 'act_B' }, { campaignId: 'c4', adAccountId: 'act_C' }];
const data = { act_A: { age: [row('25-34', 1000, 2), row('35-44', 500, 2)], gender: [row('female', 1500, 4)] }, act_B: { age: [row('25-34', 3000, 20), row('45-54', 900, 5)], gender: [row('female', 3900, 25)] }, act_C: { age: [row('35-44', 700, 6)], gender: [row('male', 700, 6)] } };
const mk = (calls, failFor = []) => async ({ adAccountId, campaignIds }) => { calls.push({ adAccountId, campaignIds }); if (failFor.includes(adAccountId)) return { available: false, reason: 'User request limit reached' }; const d = data[adAccountId]; return { available: true, age: d.age, gender: d.gender, country: [], region: [], platform: [], placement: [], sampleWarning: null }; };

console.log('1. campaigns spread over 3 ad accounts → each account is asked for ITS campaigns only, answers are summed');
{ const calls = []; const r = await fetchAudienceBreakdownForCampaigns({ campaigns: camps, window: win, fetchOne: mk(calls) });
  ok('3 calls, one per ad account, each with only its own campaign ids', calls.length === 3 && calls.find((c) => c.adAccountId === 'act_A').campaignIds.join() === 'c1,c2' && calls.find((c) => c.adAccountId === 'act_B').campaignIds.join() === 'c3', JSON.stringify(calls));
  const a25 = r.age.find((x) => x.value === '25-34'); const a35 = r.age.find((x) => x.value === '35-44');
  ok('25-34 = 2 + 20 purchases, spend 4000, CPA recomputed (not averaged)', a25.purchases === 22 && a25.spend === 4000 && a25.cpa === 181.82, JSON.stringify(a25));
  ok('35-44 = 2 + 6 purchases from two different accounts', a35.purchases === 8 && a35.spend === 1200, JSON.stringify(a35));
  ok('total age purchases = 35 (not the first account only = 4)', r.age.reduce((t, x) => t + x.purchases, 0) === 35);
  ok('gender summed across accounts (female 29, male 6)', r.gender.find((x) => x.value === 'female').purchases === 29 && r.gender.find((x) => x.value === 'male').purchases === 6);
  ok('available, 3 asked / 3 answered, no partial note', r.available && r.accountsAsked === 3 && r.accountsAnswered === 3 && r.partial.length === 0 && !r.sampleWarning, JSON.stringify({ w: r.sampleWarning }));
  ok('rows sorted by purchases, most first', r.age[0].value === '25-34'); }

console.log('\n2. one account throttled → the others still count, and the result SAYS it is partial');
{ const r = await fetchAudienceBreakdownForCampaigns({ campaigns: camps, window: win, fetchOne: mk([], ['act_B']) });
  ok('still available, 2 of 3 answered, act_B listed as partial with the reason', r.available && r.accountsAnswered === 2 && r.partial.length === 1 && r.partial[0].adAccountId === 'act_B' && /limit/.test(r.partial[0].reason), JSON.stringify(r.partial));
  ok('the sample warning tells the owner the numbers cover 2 of 3 accounts', /2 حساب إعلاني من 3/.test(r.sampleWarning || ''), r.sampleWarning);
  ok('purchases only from the answering accounts (15, never invented for act_B)', r.age.reduce((t, x) => t + x.purchases, 0) === 4 + 6 + 0 + 0 + 0 || r.age.reduce((t, x) => t + x.purchases, 0) === 10, String(r.age.reduce((t, x) => t + x.purchases, 0))); }

console.log('\n3. every account fails → unavailable with the real reason (never an empty "success")');
{ const r = await fetchAudienceBreakdownForCampaigns({ campaigns: camps, window: win, fetchOne: mk([], ['act_A', 'act_B', 'act_C']) });
  ok('available=false, reason is Meta\'s, all three listed', r.available === false && /limit/.test(r.reason) && r.partial.length === 3, JSON.stringify(r)); }

console.log('\n4. a single account / no campaigns behave exactly as before');
{ const calls = []; const r = await fetchAudienceBreakdownForCampaigns({ campaigns: [{ campaignId: 'c1', adAccountId: 'act_A' }, { campaignId: 'c2', adAccountId: 'act_A' }], window: win, fetchOne: mk(calls) });
  ok('one call, the untouched single-account answer', calls.length === 1 && r.age.length === 2 && r.adAccountId === undefined);
  const calls2 = []; await fetchAudienceBreakdownForCampaigns({ campaigns: [], window: win, fetchOne: async (a) => { calls2.push(a); return { available: false, reason: 'none' }; } });
  ok('no campaigns → the normal "no campaigns" path (adAccountId null, no ids)', calls2.length === 1 && calls2[0].adAccountId === null && calls2[0].campaignIds.length === 0); }

console.log('\n5. a throw from one account is contained');
{ const r = await fetchAudienceBreakdownForCampaigns({ campaigns: camps, window: win, fetchOne: async (a) => { if (a.adAccountId === 'act_C') throw new Error('boom'); return mk([])(a); } });
  ok('the other two answer, act_C is partial ("boom")', r.available && r.accountsAnswered === 2 && r.partial[0].reason === 'boom'); }

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
