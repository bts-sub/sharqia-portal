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
//   · طازجٌ (أقلّ من ٤٥ ثانية) ⇒ يُردّ في الحال، ويُجدَّد في الخلفية.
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
const FRESH_MS = 45 * 1000;                   // يُخدم بلا انتظارِ أودو
const STALE_MS = 24 * 60 * 60 * 1000;         // يصلح بديلًا عن الفراغ
const inflight = new Set();                   // تجديدٌ واحدٌ لكلِّ مفتاح

export const keyOf = (userId, label) => `${userId}|${label}`;

export function remember(key, data) {
  if (LAST.has(key)) LAST.delete(key);        // يُعاد إلى آخر الصفّ
  else if (LAST.size >= MAX) LAST.delete(LAST.keys().next().value);
  LAST.set(key, { data, at: Date.now() });
}

/** نسخةٌ طازجةٌ تُردّ في الحال، أو null. */
export function fresh(key) {
  const v = LAST.get(key);
  return v && Date.now() - v.at < FRESH_MS ? v.data : null;
}

/** نسخةٌ قديمةٌ تصلح بديلًا عن الفراغ عند تعذّر أودو، أو null. */
export function stale(key) {
  const v = LAST.get(key);
  return v && Date.now() - v.at < STALE_MS ? v.data : null;
}

/** تجديدٌ في الخلفية لا ينتظره أحد — وخطؤه لا يمسّ أحدًا. */
export function refreshSoon(key, fn) {
  if (inflight.has(key)) return;
  inflight.add(key);
  Promise.resolve()
    .then(fn)
    .then((v) => { remember(key, v); })
    .catch(() => { /* أودو مشغول — تبقى النسخةُ السابقة */ })
    .finally(() => inflight.delete(key));
}

/** كتابةٌ أو إشعارٌ يخصّ هذا المستخدم: لا يُردّ له خزنٌ أقدمُ منهما. */
export function dropUser(userId) {
  if (!userId) return;
  const p = String(userId) + "|";
  for (const k of [...LAST.keys()]) if (k.startsWith(p)) LAST.delete(k);
}

export function stats() {
  return { entries: LAST.size, inflight: inflight.size };
}
