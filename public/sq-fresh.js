// ===========================================================================
// sq-fresh.js — الطلبُ يُرفع فيظهر في «طلباتي» في الحال.
//
// الشكوى: «عملت طلبات ورسالة النجاح ظهرت، بس ما ظهرتش في طلباتي».
//
// والسبب — بعد تتبّعٍ في أودو وفي سجلّ الخادم وفي الحزمة:
//   · الطلباتُ **تُسجَّل في أودو فعلًا** (ثمانيةٌ في ذلك اليوم، كلُّها على
//     الموظفة الصحيحة، وتصل وارِدَ مديرها). فلا فقدَ بيانات.
//   · لكنّ قائمةَ «طلباتي» تُقرأ من مخزونِ إقلاعٍ في المتصفّح
//     (`sq.boot.<login>`) عمرُه **أربعٌ وعشرون ساعة**، ولا يُحدَّث إلّا حين
//     تُركَّب الشاشةُ من جديد. والتحديثُ الدوريُّ كلَّ دقيقتين يجلب
//     الإشعاراتِ وحدَها ويمرّر `requests: []` — فلا يمسّ الطلبات.
//   فمن رفع طلبًا ثمّ فتح «طلباتي» رأى قائمةَ ما قبل طلبه، ولا يُصلحها إلّا
//   إغلاقُ التطبيق وفتحُه. ورأينا أثرَها في السجلّ: التطبيقُ يفتح طلبًا
//   برقمٍ قديمٍ لم يعد موجودًا فيردّ الخادمُ 404.
//
// والعلاج هنا لا في الحزمة: تُراقَب كتاباتُ `/api/requests`، فإن نجحت
// أُسقط مخزونُ الإقلاع ونودي تحديثُ الشاشة الذي في الحزمة أصلًا
// (`SQ_navFn({name:"refresh"})` — هو نفسُه الذي تناديه الحزمة بعد تغيير
// الصورة). فيبقى العلاجُ قائمًا ولو أُعيد بناءُ الحزمة.
//
// ⚠️ ولا يُقرأ جسمُ أيّ ردّ ولا يُغيَّر: يُقرأ `ok` وحدَه ويُمرَّر الوعدُ كما
//    هو. وصفحةُ المبيعات لا تُحمّل هذا الملفّ أصلًا (مدخلُه في صفحة
//    التطبيق وحدَها).
// ===========================================================================
(function () {
  "use strict";
  if (window.SQ_FRESH) return;
  window.SQ_FRESH = true;
  if (typeof window.fetch !== "function") return;

  var BOOT = "sq.boot.";
  var WRITE = /\/api\/requests(\/|\?|$)/;
  var HOME = /\/api\/home(\?|$)/;

  function dropBoot() {
    try {
      Object.keys(localStorage)
        .filter(function (k) { return k.indexOf(BOOT) === 0; })
        .forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) { /* لا يضرّ */ }
  }

  function refresh() {
    try {
      if (typeof window.SQ_navFn === "function") window.SQ_navFn({ name: "refresh" });
    } catch (e) { /* الحزمةُ ستُحدِّث عند التركيب التالي */ }
  }

  // إعاداتُ المحاولة عند إقلاعٍ ناقص: ثلاثٌ ثمّ يُترك الأمرُ للدورة التالية.
  var WAITS = [5000, 15000, 40000];
  var tries = 0;

  var orig = window.fetch;
  window.fetch = function (input, init) {
    var out = orig.apply(this, arguments);
    try {
      var url = typeof input === "string" ? input
        : (input && typeof input.url === "string" ? input.url : "");
      var method = String((init && init.method)
        || (input && input.method) || "GET").toUpperCase();
      if (method !== "GET" && method !== "HEAD" && WRITE.test(url)) {
        out.then(function (res) {
          if (!res || !res.ok) return;      // الفاشلُ لا يُسقط مخزونًا
          dropBoot();
          // مهلةٌ قصيرة: الحزمةُ تُظهر رسالةَ النجاح وتنتقل، والتحديثُ
          // بعدها فلا يُقطع عليها انتقالُها.
          setTimeout(refresh, 450);
        }).catch(function () { /* شبكةٌ سقطت — لا شأن لنا */ });
      }
      // ══ إقلاعٌ ناقصٌ لا يُترك فراغًا ══════════════════════════════════
      // الخادمُ صار يُعلن في `partial` أسماءَ الأقسام التي تعذّرت (أودو
      // يردّ 429 عادةً). والشاشةُ حينها تقول «لا يوجد فريق» و«لا توجد
      // طلبات» — فراغٌ كاذبٌ يبقى إلى أن يُغلق الموظفُ التطبيقَ ويفتحه.
      // فتُعاد المحاولةُ ثلاثًا بانتظارٍ متزايد، ومن تلقاء نفسها.
      if (method === "GET" && HOME.test(url)) {
        out.then(function (res) {
          if (!res || !res.ok || typeof res.clone !== "function") return;
          // نسخةٌ مستقلّة: جسمُ الردِّ الأصليِّ لا يُقرأ ولا يُستهلك.
          res.clone().json().then(function (j) {
            var p = (j && j.partial) || [];
            if (!p.length) { tries = 0; return; }
            if (tries >= WAITS.length) return;
            var wait = WAITS[tries++];
            setTimeout(refresh, wait);
          }).catch(function () { /* ردٌّ غيرُ JSON — لا شأن لنا */ });
        }).catch(function () { /* شبكةٌ سقطت */ });
      }
    } catch (e) { /* أيُّ خللٍ هنا لا يمسّ النداءَ نفسَه */ }
    return out;
  };

  // ══ وصولُ طلبٍ جديدٍ من غيرك ══════════════════════════════════════════
  // الشكوى: «طلبتُ طلبًا، ومديري جاءته الرسالة، لكنّ «طلبات فريقي» فارغة».
  //
  // والسبب: قائمةُ الطلبات تُجلب **عند تركيب الشاشة وحدَه**. والتحديثُ
  // الدوريُّ في الحزمة يجلب الإشعاراتِ كلَّ دقيقتين ويمرّر طلباتٍ فارغة،
  // والمختزِلُ يُبقي القديمةَ كما هي. فالإشعارُ يصل والقائمةُ لا تتغيّر —
  // ولا يراها المديرُ حتى يُغلق التطبيق ويفتحه.
  //
  // فيُراقَب أحدثُ إشعار: إن تغيّر فقد وقع شيءٌ يخصّ صاحبَ الجهاز، فيُنادى
  // تحديثُ الشاشة الذي في الحزمة نفسِها. ولا يُنادى إلّا عند التغيّر —
  // فلا بناءَ دوريٌّ ثقيل.
  var lastTop = null;
  function watch() {
    if (document.visibilityState !== "visible") return;
    fetch("/api/notifications", { cache: "no-store", credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var recs = (j && (j.records || (Array.isArray(j) ? j : null))) || [];
        var top = recs.length ? (recs[0].id != null ? recs[0].id : recs[0].name) : null;
        if (top == null) return;
        if (lastTop === null) { lastTop = top; return; }   // أوّلُ قراءةٍ مرجع
        if (String(top) !== String(lastTop)) {
          lastTop = top;
          dropBoot();
          refresh();
        }
      })
      .catch(function () { /* شبكةٌ — تُعاد المحاولةُ في الدورة التالية */ });
  }
  setInterval(watch, 120000);
  setTimeout(watch, 8000);               // مرجعٌ أوّلُ بعد استقرار الشاشة
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") watch();
  });
})();
