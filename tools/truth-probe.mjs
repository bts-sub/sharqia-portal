// ===========================================================================
// tools/truth-probe.mjs — هل يكذب الفراغُ فعلًا؟ سؤالٌ لمتصفّحٍ حقيقيّ.
//
// `regression.mjs` يقول «الكودُ مكتوب». وهذا يقول «الموظفُ لا يُكذَب
// عليه»: يفتح التطبيقَ، ويدخل، ثمّ **يُسقط `/api/home` عمدًا** ويقرأ ما
// يراه على الشاشة.
//
// ثلاثةُ أسئلة:
//   ١) أيُرَدُّ المحفوظُ بدل الفراغ، فتبقى الطلباتُ ظاهرة؟
//   ٢) أيظهر شريطٌ يقول متى حُفظ، وفيه «إعادة المحاولة»؟
//   ٣) وبلا محفوظٍ — أيقول «تعذّر» أم يختلق «لا توجد طلبات»؟
//
// ⚠️ لا يُشغَّل على الإنتاج: يحتاج حسابًا، ويُسقط نداءاتٍ عمدًا.
//    يُشغَّل على نسخة sqtest المؤقّتة كأخيه ui-regression.mjs.
// ===========================================================================
import puppeteer from 'puppeteer';

const BASE = process.env.BASE || 'http://127.0.0.1:4001';
const LOGIN = process.env.LOGIN;
const PASS = process.env.PASS;
if (!LOGIN || !PASS) { console.error('LOGIN و PASS مطلوبتان.'); process.exit(2); }

const out = [];
const ok = (n, pass, note) => {
  out.push({ n, pass: !!pass });
  console.log((pass ? 'PASS  ' : 'FAIL  ') + n + (note ? '\n        ' + note : ''));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 420, height: 900 });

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

// ══ الدخول ═════════════════════════════════════════════════════════════
// ⚠️ ويُعاد إن لم يقع: التطبيقُ يُعيد تحميلَ نفسِه مرّةً عند أوّل فتحةٍ بعد
//    نشرِ نسخةٍ جديدة، فتضيع القيمُ المكتوبةُ والنقرةُ معها — ويسقط الفحصُ
//    على التوقيت لا على خلل.
const DISMISS = '\u2715';          // ✕ — بالرمز لا بالحرف، فلا يفسده ترميز
async function attemptLogin() {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(9000);
  for (let round = 0; round < 3; round++) {
    await ev((x) => {
      const b = [...document.querySelectorAll('button')]
        .find(e => (e.textContent || '').trim() === x);
      if (b) b.click();
    }, DISMISS);
    await sleep(600);
    const typed = await ev((lg, pw) => {
      const set = (el, v) => {
        const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
        d.set.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const ins = [...document.querySelectorAll('input')];
      const u = ins.find(i => i.type === 'text' || i.type === 'email');
      const p = ins.find(i => i.type === 'password');
      if (!u || !p) return false;
      set(u, lg); set(p, pw);
      return u.value === lg && p.value === pw;
    }, LOGIN, PASS);
    await sleep(400);
    const clicked = typed && await ev(() => {
      const b = [...document.querySelectorAll('button')]
        .find(x => !x.disabled && /تسجيل الدخول/.test(x.textContent || ''));
      if (!b) return false;
      b.click();
      return true;
    });
    if (!clicked) { await sleep(3000); continue; }
    for (let i = 0; i < 24; i++) {
      await sleep(1500);
      if (await ev(() => Object.keys(localStorage)
        .some(z => z.indexOf('sq.boot.truth.') === 0))) return true;
      // رجعت الشاشةُ إلى الدخول؟ (إعادةُ تحميلٍ) — أعِد الكَرّة.
      if (i > 8 && await ev(() => !!document.querySelector('input[type=password]'))) break;
    }
  }
  return false;
}

const saved = await attemptLogin();
ok('[١] آخرُ إقلاعٍ ناجحٍ حُفظ على الجهاز', saved,
  saved ? '' : 'keys=' + (await ev(() => Object.keys(localStorage).join(',')))
    + ' | ' + (await ev(() => (document.body.innerText || '').slice(0, 120))));
if (!saved) { await browser.close(); process.exit(1); }

const stamp = await ev(() => {
  try {
    const k = Object.keys(localStorage)
      .find(z => z.indexOf('sq.boot.truth.') === 0);
    return JSON.parse(localStorage.getItem(k) || '{}').at || 0;
  } catch (e) { return 0; }
});
ok('[٢] ومعه تاريخُه', stamp > 0 && Date.now() - stamp < 10 * 60 * 1000);

const sawReal = await ev(() => (document.body.innerText || '').length);

// ══ إسقاطُ /api/home عمدًا ══════════════════════════════════════════════
// ⚠️ و`/sw.js` يُمنع معه: الصفحةُ تُعيد تسجيلَ عامل الخدمة عند كلِّ تحميل.
await page.setRequestInterception(true);
page.on('request', req => {
  const u = req.url();
  if (/\/api\/home(\?|$)/.test(u) || /\/sw\.js(\?|$)/.test(u)) {
    req.abort('failed').catch(() => {});
  } else req.continue().catch(() => {});
});

// ⚠️ ويُنزَع عاملُ الخدمة قبلَ كلِّ تحميل: نداءاتُه لا تمرّ باعتراض
//    المتصفّح، فكان يخدم `/api/home` من مخزونه فلا يقع العطلُ الذي
//    نفحصه. والمتصفّحُ يخدم `/sw.js` من ذاكرته أحيانًا فيعود بعد نزعه.
//    وهو طبقةٌ ثانيةٌ لها عقدُها، وهذا فحصُ الطبقة التي في الصفحة.
async function killSW() {
  await ev(async () => {
    if ('serviceWorker' in navigator) {
      const rs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(rs.map(r => r.unregister()));
    }
    if (window.caches) {
      const names = await caches.keys();
      await Promise.all(names.map(n => caches.delete(n)));
    }
  });
  await sleep(1200);
}
await killSW();

// ⚠️ وبإعادةِ تحميلٍ لا بـ`SQ_navFn({name:"refresh"})`: ذاك يُعيد الرسمَ
//    من مخزون الجهاز ولا يُعيد نداءَ `/api/home` دائمًا — فلا يقع العطلُ
//    الذي نفحصه أصلًا. والإقلاعُ من جديدٍ هو ما يفعله الموظفُ فعلًا.
await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(12000);

// ⚠️ والمحفوظُ يبقى بعد استعماله: كان مفتاحُه بلا اسمِ صاحبه فيمسحه
//    `Sq9wipe` عند كلِّ دخول — فالسقوطُ مرّتين متتاليتين لا يجد في
//    الثانية شيئًا. (رُصد في هذا الفحص نفسِه.)
ok('[٣أ] والمحفوظُ يبقى لمرّةٍ ثانية',
  await ev(() => Object.keys(localStorage)
    .some(z => z.indexOf('sq.boot.truth.') === 0)));

const bar = await ev(() => {
  const el = document.getElementById('sq-truth-bar');
  if (!el) return null;
  return {
    text: (el.innerText || '').trim(),
    hasRetry: [...el.querySelectorAll('button')]
      .some(b => /إعادة المحاولة/.test(b.textContent || '')),
  };
});
ok('[٣] سقط الخادمُ فظهر شريط', !!bar, bar ? '' : 'لا شريطَ على الشاشة');
ok('[٤] وفيه «إعادة المحاولة»', !!(bar && bar.hasRetry));
ok('[٥] ويقول إنّها بياناتٌ محفوظةٌ ومتى',
  !!(bar && /آخرُ بياناتٍ محفوظة/.test(bar.text) && /\d{1,2}:\d{2}/.test(bar.text)),
  bar ? bar.text : '');

const stillFull = await ev(() => (document.body.innerText || '').length);
ok('[٦] والشاشةُ لم تُفرَّغ', stillFull > sawReal * 0.6,
  'قبل=' + sawReal + ' بعد=' + stillFull);
ok('[٧] ولا تقول «لا توجد طلبات» كذبًا',
  !(await ev(() => /لا توجد طلبات|لا يوجد موظفون/.test(document.body.innerText || ''))));

// ══ وبلا محفوظٍ: لا يُختلَق شيء ═════════════════════════════════════════
await killSW();
await ev(() => {
  Object.keys(localStorage)
    .filter(z => z.indexOf('sq.boot.truth.') === 0)
    .forEach(z => localStorage.removeItem(z));
});
await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(12000);
const bare = await ev(() => {
  const el = document.getElementById('sq-truth-bar');
  return el ? (el.innerText || '').trim() : null;
});
ok('[٨] وبلا محفوظٍ يقول الحقيقةَ ولا يختلق',
  !!(bare && /تعذّر تحميلُ البيانات/.test(bare)), bare || 'لا شريط');

// ══ التكبيرُ مسموح ══════════════════════════════════════════════════════
const vp = await ev(() => {
  const m = document.querySelector('meta[name="viewport"]');
  return m ? m.getAttribute('content') : '';
});
ok('[٩] والتكبيرُ غيرُ ممنوع',
  !/user-scalable\s*=\s*no/.test(vp) && /maximum-scale=5/.test(vp), vp);

await browser.close();
const bad = out.filter(r => !r.pass).length;
console.log('');
console.log(bad ? `RESULT: ${out.length - bad}/${out.length} — ${bad} ساقطًا`
  : `RESULT: ${out.length}/${out.length} — الفراغُ لم يعد يكذب`);
process.exit(bad ? 1 : 0);
