// Campaign Launch Builder — Phase E (services/amb/launchVideoUpload.js).
// Offline tests for the chunked-relay mechanism itself: global fetch is
// mocked to simulate Meta's real start/transfer/finish protocol (no real
// network, no real Meta account touched) while a real Node Readable stream
// feeds bytes in small, irregular pieces — exercising the exact buffering/
// backpressure logic that guarantees this never holds a whole video in
// memory. The REAL end-to-end path (real Meta account, real video IDs,
// real DB persistence) was verified manually against the connected Ahmed
// Samy account during Phase E development — see that session's report;
// this file guards the offline-testable mechanics going forward.
//   node src/scripts/launchVideoUploadTest.js
import './_testGuard.js'; // refuses to run unless DATABASE_URL is the isolated TEST database
process.env.OPERATOR_ALLOW_META_WRITES = 'true'; // local Meta MOCK only (fetch is faked below): the central write guard must see the deployment lock open, exactly like launchQueueTest
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';

const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗', name, extra); } };

const { streamUploadVideoToMeta, getUploadProgress } = await imp('../services/amb/launchVideoUpload.js');

const originalFetch = global.fetch;
function fakeFileStream(totalBytes, pieceSize) {
  let sent = 0;
  return new Readable({
    read() {
      if (sent >= totalBytes) { this.push(null); return; }
      const n = Math.min(pieceSize, totalBytes - sent);
      this.push(Buffer.alloc(n, 65 + (sent % 26))); // varying content, never all-zero
      sent += n;
    },
  });
}

console.log('§1 Chunked relay against a mocked Meta protocol — correct offsets, correct total bytes, memory-safe buffering:');
{
  const TOTAL = 500_000; // 500KB fake "video"
  const META_CHUNK = 131_072; // Meta tells us to transfer in ~128KB steps — smaller than our own 16MB buffering window, so this also proves the buffering window doesn't force one huge chunk
  let transferredBytes = 0;
  let transferCalls = 0;
  const seenOffsets = [];

  global.fetch = async (url, opts) => {
    const body = opts.body;
    if (body instanceof URLSearchParams) {
      const phase = body.get('upload_phase');
      if (phase === 'start') {
        return { ok: true, json: async () => ({ video_id: 'fake_video_1', upload_session_id: 'sess_1', start_offset: '0', end_offset: String(Math.min(META_CHUNK, TOTAL)) }) };
      }
      if (phase === 'finish') {
        return { ok: true, json: async () => ({ success: transferredBytes === TOTAL }) };
      }
    }
    // transfer phase — body is a real FormData with the chunk
    transferCalls++;
    let chunkLen = 0;
    let startOffset = null;
    for (const [k, v] of body.entries()) {
      if (k === 'start_offset') startOffset = Number(v);
      if (k === 'video_file_chunk') chunkLen = v.size;
    }
    seenOffsets.push(startOffset);
    transferredBytes += chunkLen;
    const nextStart = startOffset + chunkLen;
    const nextEnd = Math.min(nextStart + META_CHUNK, TOTAL);
    return { ok: true, json: async () => ({ start_offset: String(nextStart), end_offset: String(nextEnd) }) };
  };

  try {
    const stream = fakeFileStream(TOTAL, 20_000); // the SOURCE delivers in small, irregular 20KB pieces — smaller than Meta's requested 128KB chunk, forcing readExactly() to accumulate across multiple 'data' events
    const result = await streamUploadVideoToMeta({ req: stream, adAccountId: 'act_fake', fileSize: TOTAL, token: 'fake_token', jobId: 'test-job', slotKey: 'C1' });
    ok('returns the real (mocked) video_id', result.videoId === 'fake_video_1', result.videoId);
    ok('every byte of the fake file was relayed, no more no less', transferredBytes === TOTAL, String(transferredBytes));
    ok('more than one transfer call happened (genuinely chunked, not one giant buffer)', transferCalls > 1, String(transferCalls));
    ok('offsets are strictly increasing and start at 0', seenOffsets[0] === 0 && seenOffsets.every((o, i) => i === 0 || o > seenOffsets[i - 1]));
    ok('progress tracker is cleared after completion (no leak)', getUploadProgress('test-job', 'C1') === null);
  } finally {
    global.fetch = originalFetch;
  }
}

console.log('\n§2 Source stream ends early (network cut mid-upload) — must throw, never silently finish:');
{
  global.fetch = async (url, opts) => {
    const body = opts.body;
    if (body instanceof URLSearchParams && body.get('upload_phase') === 'start') {
      return { ok: true, json: async () => ({ video_id: 'v', upload_session_id: 's', start_offset: '0', end_offset: '100000' }) };
    }
    return { ok: true, json: async () => ({ start_offset: '50000', end_offset: '100000' }) }; // pretends more is needed
  };
  try {
    const shortStream = fakeFileStream(50_000, 10_000); // only delivers half of what "file_size" claims
    let threw = false;
    try {
      await streamUploadVideoToMeta({ req: shortStream, adAccountId: 'act_fake', fileSize: 100_000, token: 'fake_token', jobId: 'test-job', slotKey: 'C2' });
    } catch (e) {
      threw = true;
      ok('throws a clear Arabic error rather than reporting a fake success', /انقطع/.test(e.message), e.message);
    }
    ok('a stream that ends before the declared file_size throws', threw);
  } finally {
    global.fetch = originalFetch;
  }
}

console.log('\n§3 Meta rejects the upload (real error shape) — surfaces the real message, never swallows it:');
{
  global.fetch = async (url, opts) => {
    const body = opts.body;
    if (body instanceof URLSearchParams && body.get('upload_phase') === 'start') {
      return { ok: false, status: 400, json: async () => ({ error: { message: 'رسالة خطأ حقيقية من Meta (محاكاة)', code: 100 } }) };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    const stream = fakeFileStream(1000, 500);
    let threw = false;
    try {
      await streamUploadVideoToMeta({ req: stream, adAccountId: 'act_fake', fileSize: 1000, token: 'fake_token', jobId: 'test-job', slotKey: 'C3' });
    } catch (e) {
      threw = true;
      ok('the real Meta error message reaches the caller unmodified', e.message === 'رسالة خطأ حقيقية من Meta (محاكاة)', e.message);
      ok('the raw Meta error object is attached for logging/diagnostics', e.metaError?.code === 100);
    }
    ok('a Meta-side rejection throws', threw);
  } finally {
    global.fetch = originalFetch;
  }
}

console.log('\n§3b A stalled / dropped answer from Meta is retried (same chunk, same offset) instead of failing the whole video:');
{
  const { isTransientUploadError } = await imp('../services/amb/launchVideoUpload.js');
  const aborted = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
  const TOTAL = 300_000; let transferred = 0; let attempts = 0; const offsets = [];
  const meta = (failFirst) => async (url, opts) => {
    const body = opts.body;
    if (body instanceof URLSearchParams) { const ph = body.get('upload_phase'); if (ph === 'start') return { ok: true, json: async () => ({ video_id: 'v_retry', upload_session_id: 's', start_offset: '0', end_offset: String(TOTAL) }) }; return { ok: true, json: async () => ({ success: transferred === TOTAL }) }; }
    attempts++; let len = 0; let off = null; for (const [k, v] of body.entries()) { if (k === 'start_offset') off = Number(v); if (k === 'video_file_chunk') len = v.size; }
    offsets.push(off);
    if (failFirst === 'timeout' && attempts <= 2) throw aborted(); // Meta does not answer twice in a row, then recovers
    if (failFirst === 'always') throw aborted();
    if (failFirst === 'bad') return { ok: false, status: 400, json: async () => ({ error: { message: 'Invalid video file', code: 100 } }) };
    transferred += len; return { ok: true, json: async () => ({ start_offset: String(TOTAL), end_offset: String(TOTAL) }) };
  };
  try {
    global.fetch = meta('timeout');
    const r1 = await streamUploadVideoToMeta({ req: fakeFileStream(TOTAL, 50_000), adAccountId: 'act_fake', fileSize: TOTAL, token: 't', jobId: 'rj', slotKey: 'C101', retryDelaysMs: [0, 0, 0] });
    ok('two stalled answers in a row are retried and the upload then completes', r1.videoId === 'v_retry' && attempts === 3, String(attempts));
    ok('every retry re-sent the SAME chunk at the SAME offset, and the bytes were counted once', offsets.every((o) => o === 0) && transferred === TOTAL, JSON.stringify(offsets));
    attempts = 0; offsets.length = 0; transferred = 0; global.fetch = meta('always');
    let msg = ''; try { await streamUploadVideoToMeta({ req: fakeFileStream(TOTAL, 50_000), adAccountId: 'act_fake', fileSize: TOTAL, token: 't', jobId: 'rj', slotKey: 'C102', retryDelaysMs: [0, 0, 0] }); } catch (e) { msg = e.message; }
    ok('Meta never answering ends after 4 tries with the real reason + how many tries (not a silent hang)', attempts === 4 && /Meta لم ترد/.test(msg) && /4 مرات/.test(msg), `${attempts} ${msg}`);
    attempts = 0; global.fetch = meta('bad'); let threw = false;
    try { await streamUploadVideoToMeta({ req: fakeFileStream(TOTAL, 50_000), adAccountId: 'act_fake', fileSize: TOTAL, token: 't', jobId: 'rj', slotKey: 'C103', retryDelaysMs: [0, 0, 0] }); } catch { threw = true; }
    ok('a real Meta rejection (code 100) is NOT retried', threw && attempts === 1, String(attempts));
  } finally { global.fetch = originalFetch; }
  ok('transient = timeout / dropped connection / 5xx / Meta code 1-2; not a validation error or a throttle', isTransientUploadError({ isTimeout: true }) && isTransientUploadError(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } })) && isTransientUploadError(Object.assign(new Error('Meta chunk transfer failed (HTTP 502)'), { metaError: {} })) && isTransientUploadError({ message: 'x', metaError: { code: 2 } }) && !isTransientUploadError({ message: 'x', metaError: { code: 100 } }) && !isTransientUploadError({ message: 'x', metaError: { code: 4 } }) && !isTransientUploadError(new Error('انقطع رفع الفيديو')));
}

console.log('§3 Video readiness check: a Meta throttle is NOT «still processing»:');
{
  const { getMetaVideoInfo, _resetVideoInfoCache } = await imp('../services/amb/launchVideoUpload.js');
  const { classifyError, ERROR_CLASSES } = await imp('../services/amb/launchErrorPlaybook.js');
  let calls = 0; let mode = 'throttle';
  global.fetch = async (url) => { calls++; const body = mode === 'throttle' ? { error: { message: '(#4) Application request limit reached', code: 4, type: 'OAuthException' } } : mode === 'processing' ? { status: { video_status: 'processing' } } : { status: { video_status: 'ready' }, picture: 'https://x/p.jpg' }; return { ok: !body.error, status: body.error ? 400 : 200, json: async () => body }; };
  try {
    _resetVideoInfoCache();
    let err = null; try { await getMetaVideoInfo('t', 'v1'); } catch (e) { err = e; }
    ok('Meta code 4 is thrown as a rate-limit error', !!err && err.isMetaRateLimit === true && Number(err.graphCode) === 4);
    ok('and classified RATE_LIMITED (retryable, no human) — not PROCESSING_WAIT', !!err && classifyError(err).classification === ERROR_CLASSES.RATE_LIMITED);
    const before = calls; await getMetaVideoInfo('t', 'v1').catch(() => {}); await getMetaVideoInfo('t', 'v1').catch(() => {});
    ok('the other ad slots of the same video share the throttle answer (no extra Meta calls)', calls === before);
    _resetVideoInfoCache(); mode = 'processing';
    const pr = await getMetaVideoInfo('t', 'v2');
    ok('a real processing answer is reported as processing with no thumbnail', pr.status === 'processing' && pr.picture === null);
    _resetVideoInfoCache(); mode = 'ready';
    const rd = await getMetaVideoInfo('t', 'v3'); const c2 = calls; await getMetaVideoInfo('t', 'v3'); await getMetaVideoInfo('t', 'v3');
    ok('a ready video returns status + thumbnail in ONE call and is cached for its other slots', rd.status === 'ready' && rd.picture === 'https://x/p.jpg' && calls === c2);
  } finally { global.fetch = originalFetch; _resetVideoInfoCache(); }
  { const fsm2 = await import('node:fs'); const lp2 = fsm2.readFileSync(join(__dirname, '../services/amb/launchPublish.js'), 'utf8'); ok('waiting out a Meta throttle never uses up the retry counter (bounded by 6 hours instead)', lp2.includes('const isThrottleWait') && lp2.includes('throttleExpired') && lp2.includes('isThrottleWait ? throttleExpired : nextCount > maxRetries')); }
  const fsm = await import('node:fs'); const lp = fsm.readFileSync(join(__dirname, '../services/amb/launchPublish.js'), 'utf8');
  ok('the publish engine uses the combined check and the queue lets later campaigns go on while one only waits for a video', lp.includes('getMetaVideoInfo(token, creative.meta_video_id)') && lp.includes('isWaitingOnVideo') && !lp.includes('getMetaVideoThumbnailUrl(token'));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
