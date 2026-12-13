// ===========================================================================
// homeCache.js — إقلاعُ الشاشة لا ينتظر أودو.
//
// القياس (٢٠٢٦-١٢-١٣، حسابُ مديرٍ مباشرٍ له ٥٢ طلبًا في وارده):
//   /api/home = ١٦ ثمّ ١٦ ثمّ ٣٣ ثانية. وفيه أحدَ عشرَ قسمًا، كلُّ قسمٍ
//   أربعةُ نداءاتِ أودو أو خمسة، ولا يخرج إلى أودو أكثرُ من أربعةٍ معًا،
//   وأوّلُ 429 يوقف الخارجَ كلَّه ثوانيَ. فالمجموع ~٥٥ ذهابًا وإيابًا.
//   ومهلةُ الإلغاء في الواجهة ٤٥ ثانية: فإن تجاوزها الإقلاعُ لم يصل شيء،
//   وبقيت الشاشةُ على مخزونها الفارغ — والإشعاراتُ تصل لأنّها من مخزن
//   الخادم لا من أودو. وهذا بالضبط ما اشتكى منه: «فريقي» بلا فريق،
//   و«طلباتي» و«طلبات فريقي» فارغتان، والإشعاراتُ تصل عادي.
//
// فصار لكلِّ قسمٍ لكلِّ مستخدمٍ ثلاثُ أحوال:
//   · طازجٌ (أقلّ من خمس دقائق) ⇒ يُردّ في الحال، ويُجدَّد في الخلفية.
//     (كانت ٤٥ ثانية، فكان مَن يفتح بعدها يدفع الثمن كاملًا — وقِيس ٤٤
//     ثانيةً مرّةً، على حافّة إلغاء المتصفّح.
//   · قديمٌ (أقلّ من يوم) ⇒ لا يُردّ إلّا إن تعذّرت القراءةُ من أودو،
//     فالفراغُ الكاذب أسوأُ من بياناتٍ قديمةٍ معلومٍ قِدَمُها.
//   · لا شيء ⇒ يُقرأ من أودو كما كان.
//
// ⚠️ وكلُّ كتابةٍ تُبطل خزنَ صاحبها: من رفع طلبًا أو اعتمد لا يُردّ له
//    خزنٌ سابقٌ لكتابته. وكلُّ إشعارٍ يُبطل خزنَ مُستقبِله: المديرُ يُشعَر
//    بطلب موظفه، فلو رُدّ له الخزنُ لظهر الإشعارُ ولم تظهر القائمة.
// ===========================================================================

const LAST = new Map();                       // «userId|قسم» ⇒ { data, at }
const MAX = 800;                              // سقفُ الذاكرة: الأقدمُ يخرج
const FRESH_MS = 10 * 60 * 1000;              // يُخدم بلا انتظارِ أودو
// ⚠️ وحتى ما تجاوز الطزاجةَ يُخدم في الحال ويُجدَّد خلفَه: جهازُ آيفون
//    يقطع النداءَ الطويل (رأيناه 499 في سجلّ nginx مرّاتٍ)، فالانتظارُ
//    ستَّ عشرةَ ثانيةً يعني ألّا يصل شيءٌ أبدًا. وبيانٌ عمرُه دقائقُ
//    معلومةٌ خيرٌ من شاشةٍ فارغةٍ تقول «لا توجد طلبات».
const SWR_MS = 45 * 60 * 1000;                // يُخدم قديمًا ويُجدَّد خلفَه
const REVALIDATE_MS = 3 * 60 * 1000;          // ولا يُجدَّد ما دونَها: الطابورُ ضيّق
const STALE_MS = 24 * 60 * 60 * 1000;         // يصلح بديلًا عن الفراغ عند العطل
const inflight = new Set();                   // تجديدٌ واحدٌ لكلِّ مفتاح

export const keyOf = (userId, label) => `${userId}|${label}`;

export function remember(key, data) {
  if (LAST.has(key)) LAST.delete(key);        // يُعاد إلى آخر الصفّ
  else if (LAST.size >= MAX) LAST.delete(LAST.keys().next().value);
  LAST.set(key, { data, at: Date.now() });
}

/**
 * ما يُخدم في الحال، مع بيان هل يحتاج تجديدًا خلفَه.
 * ⚠️ ولا يُجدَّد ما هو حديثٌ جدًّا: كان كلُّ نداءٍ يُطلق تجديدَ أحدَ عشرَ
 *   قسمًا — خمسين نداءَ أودو — فيزدحم الطابورُ (أربعٌ معًا لا أكثر)
 *   ويطول القسمُ الوحيدُ غيرُ المخزون حتى بلغ النداءُ ٧٤ ثانية. فالتجديدُ
 *   لما تجاوز ثلاثَ دقائقَ وحدَه.
 */
export function cached(key) {
  const v = LAST.get(key);
  if (!v) return null;
  const age = Date.now() - v.at;
  if (age >= SWR_MS) return null;
  return { data: v.data, age, revalidate: age >= REVALIDATE_MS, stale: age >= FRESH_MS };
}

/** بعد حدثٍ يخصُّه: يُسخَّن إقلاعُه كلُّه خلفَه، والقديمُ يُخدم ريثما يتمّ. */
export function touchUser(userId) {
  scheduleWarm(userId);
}

/** نسخةٌ قديمةٌ تصلح بديلًا عن الفراغ عند تعذّر أودو، أو null. */
export function stale(key) {
  const v = LAST.get(key);
  return v && Date.now() - v.at < STALE_MS ? v.data : null;
}

/** تجديدٌ في الخلفية لا ينتظره أحد — وخطؤه لا يمسّ أحدًا. */
export function refreshSoon(key, fn) {
  if (inflight.has(key)) return;
  if (inflight.size >= 4) return;             // الخلفيةُ لا تُجوِّع المقدّمة
  inflight.add(key);
  Promise.resolve()
    .then(fn)
    .then((v) => { remember(key, v); })
    .catch(() => { /* أودو مشغول — تبقى النسخةُ السابقة */ })
    .finally(() => inflight.delete(key));
}

/** كتابةٌ من صاحبه: لا يُردّ له خزنٌ أقدمُ منها، ويُسخَّن خلفَه فورًا. */
export function dropUser(userId) {
  if (!userId) return;
  const p = String(userId) + "|";
  for (const k of [...LAST.keys()]) if (k.startsWith(p)) LAST.delete(k);
  scheduleWarm(userId);
}

// ══ التسخينُ الاستباقيّ ═══════════════════════════════════════════════
// كلُّ إبطالٍ يترك الخزنَ باردًا، وأوّلُ فتحةٍ بعده تدفع ست عشرة ثانية —
// وهي التي لا يصبر عليها الجهاز. فيُسخَّن خلفَ الحدث لا أمام الموظف.
// ⚠️ وبمهلةٍ ودفعةٍ محدودة: الإشعاراتُ تأتي متتابعةً أحيانًا، فلا يصحّ أن
//    يُطلق كلُّ واحدٍ منها إقلاعًا كاملًا إلى أودو.
let WARMER = null;                            // تُسجَّل من مسار الشاشة
const warmTimers = new Map();
let warmRunning = 0;
const WARM_DELAY = 4000;
const WARM_MAX = 2;                           // تسخينان متوازيان على الأكثر

export function setWarmer(fn) { WARMER = fn; }

export function scheduleWarm(userId) {
  if (!WARMER || !userId || warmTimers.has(userId)) return;
  const t = setTimeout(() => {
    warmTimers.delete(userId);
    if (warmRunning >= WARM_MAX) return;      // مزدحمٌ — تكفي الفتحةُ التالية
    warmRunning++;
    Promise.resolve()
      .then(() => WARMER(userId))
      .catch(() => { /* استباقيٌّ لا أكثر */ })
      .finally(() => { warmRunning--; });
  }, WARM_DELAY);
  if (t.unref) t.unref();
  warmTimers.set(userId, t);
}

export function stats() {
  return { entries: LAST.size, inflight: inflight.size };
}
