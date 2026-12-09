// ===========================================================================
// tools/ui-regression.mjs — الفحصُ في متصفّحٍ حقيقيّ (Chrome بلا واجهة).
//
// حارسُ `regression.mjs` يقرأ النصَّ ويقول «التصليحُ مكتوب». وهذا يقول
// «التصليحُ يعمل»: يفتح التطبيقَ فعلًا، ويدخل، ويضغط، ويقرأ ما يراه
// الموظف. وما لا يُقاس إلّا بالتشغيل يُقاس هنا — مسحُ المخزون عند الخروج
// مثلًا لا يُثبته وجودُ السطر، بل خلوُّ localStorage بعد الضغط.
//
// ⚠️ لا يُشغَّل على الإنتاج: يحتاج حسابًا وكلمةَ مرور. يُشغَّل على نسخةٍ
//    مؤقّتةٍ ببياناتٍ منسوخة. والطريقة:
//
//   docker run -d --name sqtest --env-file .env -e COOKIE_SECURE=false \
//     -p 127.0.0.1:4001:4000 -v /root/sqtest/data:/app/data \
//     -v /root/sharqia-portal/public:/app/public sharqia-portal-portal:latest
//   docker run --rm --network host -v /root/sqtest:/home/pptruser/work \
//     -w /home/pptruser/work -e BASE=http://127.0.0.1:4001 \
//     -e LOGIN=... -e PASS=... --entrypoint node \
//     ghcr.io/puppeteer/puppeteer:23.9.0 ui-regression.mjs
//
// ⚠️ و`COOKIE_SECURE=false` لازمةٌ لأنّ الفحصَ على http: كوكي Secure لا
//    يُرسَل، فينجح الدخولُ وتُردّ كلُّ نداءةٍ بعده ٤٠١ بلا سببٍ ظاهر.
// ===========================================================================
import puppeteer from 'puppeteer';

const BASE = process.env.BASE || 'http://127.0.0.1:4001';
const LOGIN = process.env.LOGIN;
const PASS = process.env.PASS;
if (!LOGIN || !PASS) {
  console.error('LOGIN و PASS مطلوبتان في البيئة.');
  process.exit(2);
}

const out = [];
const ok = (n, pass, note) => {
  out.push({ n, pass: !!pass });
  console.log((pass ? 'PASS  ' : 'FAIL  ') + n + (note ? '\n        ' + note : ''));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 420, height: 900 });
const errors = [];
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 160)); });

// ⚠️ التطبيقُ يُعيد تحميلَ نفسِه مرّةً عند أوّل فتحةٍ بعد نشرِ نسخةٍ جديدة
//    (يقارن SQ_BUILD بالخادم)، فيموت سياقُ التقييم. كلُّ تقييمٍ يُعاد.
async function ev(fn, ...args) {
  for (let i = 0; i < 4; i++) {
    try { return await page.evaluate(fn, ...args); }
    catch (e) {
      if (!/Execution context was destroyed|detached/.test(String(e.message))) throw e;
      await sleep(2000);
    }
  }
  throw new Error('evaluate kept losing its context');
}

await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(9000);

ok('[restore] sq-wipe.js محقونٌ و window.Sq9wipe دالّة',
  await ev(() => typeof window.Sq9wipe === 'function'));

// لافتةُ التثبيت تعلو الشاشةَ فتبتلع النقرات
await ev(() => {
  const x = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === '✕');
  if (x) x.click();
});
await sleep(500);

await ev((lg, pw) => {
  const set = (el, v) => {
    const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
    d.set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const ins = [...document.querySelectorAll('input')];
  const u = ins.find(i => i.type === 'text' || i.type === 'email');
  const p = ins.find(i => i.type === 'password');
  if (u) set(u, lg);
  if (p) set(p, pw);
}, LOGIN, PASS);
await sleep(400);
ok('الدخول: الزرُّ ضُغط', await ev(() => {
  const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').trim() === 'تسجيل الدخول');
  if (b) { b.click(); return true; }
  return false;
}));
// ⚠️ الانتظارُ على إشارةٍ لا على ساعة: الإقلاعُ ينتهي حين يُكتب مخزونُه،
//    وزمنُه يتفاوت مع حِمل أودو (ثانيةٌ ونصف في المستقرّ، وخمسٌ بعد إقلاع
//    الحاوية). والفحصُ على مهلةٍ ثابتةٍ يسقط على التوقيت لا على خلل.
for (let i = 0; i < 30; i++) {
  await sleep(1500);
  const done = await ev(() => Object.keys(localStorage).some(k => k.indexOf('sq.boot.') === 0));
  if (done) break;
}
await sleep(2500);

const afterLogin = await ev(() => ({
  boot: Object.keys(localStorage).filter(k => k.indexOf('sq.boot.') === 0),
  text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 90),
}));
// ⚠️ لا يُشترط مفتاحٌ واحدٌ بل «لا مفتاحَ لغيره»: المخزونُ يُكتب بعد أوّل
//    إقلاعٍ ناجح، وقد لا يكون كُتب بعدُ لحظةَ القياس. والذي يَعني البندَ ١
//    هو ألّا يبقى مفتاحُ حسابٍ آخر.
ok('[1] لا مخزونَ لحسابٍ آخرَ بعد الدخول',
  afterLogin.boot.length <= 1
  && afterLogin.boot.every(k => k === 'sq.boot.' + LOGIN),
  JSON.stringify(afterLogin.boot) + ' | ' + afterLogin.text);

// ── البند ١: المخزونُ لا يحفظ قائمةَ المستخدمين ──────────────────────
ok('[1] مخزونُ الإقلاع لا يحمل قائمةَ المستخدمين', await ev(() => {
  try {
    const k = Object.keys(localStorage).find(x => x.indexOf('sq.boot.') === 0);
    const v = JSON.parse(localStorage.getItem(k) || '{}');
    const u = v && v.data && v.data.users;
    return !u || (Array.isArray(u) && u.length === 0);
  } catch { return false; }
}));

// ── البند ٢ + الشارات: شاشةُ الطلبات ─────────────────────────────────
// ⚠️ التنقّلُ بالجسر لا بالنقر على نصّ: نصُّ التبويب يظهر في أكثر من عقدة.
await ev(() => window.SQ_navFn && window.SQ_navFn({ name: 'tab', tab: 'requests' }));
// ⚠️ انتظارٌ بشرطٍ لا بمهلة: الإقلاعُ يملأ المخزنَ بعد الدخول بثوانٍ
//    تتفاوت مع حِمل أودو، وفحصٌ مبكّرٌ يقرأ «لا توجد طلبات مطابقة»
//    فيسقط على توقيتٍ لا على خلل.
for (let i = 0; i < 20; i++) {
  const n = await ev(() => (document.body.innerText || '').split('HR-REQ-').length - 1);
  if (n > 0) break;
  await sleep(1500);
}
const reqs = await ev(() => {
  const lines = (document.body.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
  const cards = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^(HR-REQ-\d+)/.exec(lines[i]);
    if (m) cards[m[1]] = lines.slice(Math.max(0, i - 2), i + 5).join(' | ');
  }
  return { n: Object.keys(cards).length, cards, all: (document.body.innerText || '') };
});
console.log('        (بطاقاتٌ مقروءة: ' + reqs.n + ')');

const anyDone = Object.values(reqs.cards).find(c => /اكتمل/.test(c));
ok('[2] طلبٌ «تم التنفيذ» يقول «اكتمل» و١٠٠٪',
  !!anyDone && /100%/.test(anyDone), anyDone || 'لا بطاقةَ منتهيةٍ في القائمة');
const anyRej = Object.values(reqs.cards).find(c => /رُفض في مرحلة/.test(c));
ok('[2] طلبٌ مرفوضٌ يسمّي مرحلتَه و١٠٠٪',
  !!anyRej && /100%/.test(anyRej), anyRej || 'لا بطاقةَ مرفوضةٍ في القائمة');
ok('[2] لا «لدى:» على طلبٍ منتهٍ',
  !Object.values(reqs.cards).some(c => /اكتمل/.test(c) && /لدى:/.test(c)));
ok('[2] «موافقة المرافقين» ليست «مسودة»',
  !Object.values(reqs.cards).some(c => /المرافقين/.test(c) && /مسودة/.test(c)));

// ── البند ٦: التنقّل يبدأ من أعلى ────────────────────────────────────
await ev(() => window.scrollTo(0, 400));
await sleep(300);
await ev(() => window.SQ_navFn && window.SQ_navFn({ name: 'tab', tab: 'profile' }));
await sleep(2500);
ok('[6] التبويبُ الجديد يبدأ من أعلى الشاشة',
  (await ev(() => window.scrollY)) === 0);

// ── البند ١٤ + ١٣: البحثُ ونجمتُه ────────────────────────────────────
await ev(() => window.SQ_navFn && window.SQ_navFn({ name: 'tab', tab: 'services' }));
await sleep(2500);
await ev(() => {
  const i = [...document.querySelectorAll('input')].find(x => /ابحث/.test(x.placeholder || ''));
  if (!i) return;
  const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value');
  d.set.call(i, 'زززز');
  i.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(1500);
ok('[14] بحثٌ بلا نتيجةٍ يعرض رسالة',
  /لا توجد خدمة مطابقة/.test(await ev(() => document.body.innerText || '')));

await ev(() => {
  const i = [...document.querySelectorAll('input')].find(x => /ابحث/.test(x.placeholder || ''));
  if (!i) return;
  const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value');
  d.set.call(i, 'راتب');
  i.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(1500);
const searchStars = await ev(() => {
  const btns = [...document.querySelectorAll('button[title="تفضيل"]')];
  return { stars: btns.length, text: (document.body.innerText || '').slice(0, 120) };
});
ok('[13] نتائجُ البحث تحمل نجمةَ التفضيل',
  searchStars.stars > 0, 'نجومٌ: ' + searchStars.stars);

// ── البند ١: الخروجُ يمسح كلَّ ما لحساب ──────────────────────────────
await ev(() => {
  localStorage.setItem('sq.boot.someone.else@x.com', JSON.stringify({ at: Date.now(), data: { secret: 'x' } }));
  sessionStorage.setItem('sq-draft-إجازة سنوية', JSON.stringify({ h: { desc: 'مسوّدةُ غيري' } }));
});
const before = await ev(() => ({
  boot: Object.keys(localStorage).filter(k => k.indexOf('sq.boot.') === 0).length,
  draft: Object.keys(sessionStorage).filter(k => k.indexOf('sq-draft-') === 0).length,
}));
ok('زُرع مخزونُ حسابٍ آخرَ ومسوّدةٌ قبل الخروج',
  before.boot >= 2 && before.draft >= 1, JSON.stringify(before));

await ev(() => window.SQ_navFn && window.SQ_navFn({ name: 'tab', tab: 'profile' }));
await sleep(3000);
ok('زرُّ «تسجيل الخروج» وُجد وضُغط', await ev(() => {
  const b = [...document.querySelectorAll('button')].find(x => /تسجيل الخروج/.test(x.textContent || ''));
  if (!b) return false;
  b.click(); return true;
}));
await sleep(4000);

const after = await ev(() => ({
  boot: Object.keys(localStorage).filter(k => k.indexOf('sq.boot.') === 0),
  draft: Object.keys(sessionStorage).filter(k => k.indexOf('sq-draft-') === 0),
}));
ok('[1] لا مفتاحَ sq.boot.* بعد الخروج', after.boot.length === 0, JSON.stringify(after.boot));
ok('[1] لا مسوّدةَ sq-draft-* بعد الخروج', after.draft.length === 0, JSON.stringify(after.draft));

console.log('\nأخطاءُ الطرفيّة (' + errors.length + '):');
[...new Set(errors)].slice(0, 8).forEach(e => console.log('   ', e));
await browser.close();
const failed = out.filter(x => !x.pass).length;
console.log('\nRESULT: ' + (out.length - failed) + '/' + out.length + ' مرّت');
process.exit(failed ? 1 : 0);
