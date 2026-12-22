/* ===========================================================================
 * sq-flow.js — مسارُ الاعتماد من أودو إلى الواجهة.
 *
 * ⚠️ السبب: الحزمةُ تحمل جدولَي مسارٍ خاصَّين بها (التصنيفات والخدمات)،
 *    وقد تخلّفا عن أودو: لا مرحلةَ «مدير الموارد البشرية» فيهما. فمعاينةُ
 *    المسار في شاشة إنشاء الطلب تعرض أربعَ محطّاتٍ والطلبُ يمرّ بخمس.
 *
 *    والطلباتُ القائمةُ لم تكن مصابة: مسارُها يصل مع كلِّ سجلٍّ من الخادم
 *    (rec.flow)، وهو محسوبٌ من أودو. المصابُ هو المعاينةُ قبل الإرسال وحدَها.
 *
 * ما يفعله: ينادي /api/flows مرّةً عند الإقلاع ويضع الخريطةَ في
 * window.Sq9flow — والحزمةُ (Wf) تقرؤها قبل جدولها، فإن غابت بقي جدولُها
 * نسخةَ طوارئ. فلا شاشةَ تنكسر إن تعذّر النداء.
 *
 * ⚠️ ولا يُنتظَر: نداءٌ بلا await ولا قفل. الشاشةُ الأولى قد تُرسَم قبل
 *    وصوله، وهي شاشةُ الرئيسية لا شاشةُ إنشاء طلب — ومعاينةُ المسار لا
 *    تُفتح إلّا بعد ضغطاتٍ، وقد وصلت الخريطةُ قبلها بزمن.
 * =========================================================================== */
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  if (window.Sq9flow) return;                    // وصلت من قبل

  var TRIES = [0, 4000, 15000];                  // تصعيدٌ هادئ، ثمّ سكوت
  var at = 0;

  function apply(map) {
    if (!map || !map.categories || !Object.keys(map.categories).length) return false;
    window.Sq9flow = map;
    // لمن يفحص: من أين جاء المسار الذي تراه الشاشة
    try {
      console.log("🧭 مسارُ الاعتماد: " + (map.source === "odoo"
        ? "من أودو" : "نسخةُ الطوارئ على الخادم"));
    } catch (e) { /* لا شيء */ }
    return true;
  }

  function pull() {
    fetch("/api/flows", { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (!apply(j) && at < TRIES.length) schedule(); })
      .catch(function () { if (at < TRIES.length) schedule(); });
  }

  function schedule() {
    var wait = TRIES[at++];
    if (wait === 0) pull();
    else setTimeout(pull, wait);
  }

  schedule();
}());
