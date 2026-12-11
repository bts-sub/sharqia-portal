// ===========================================================================
// sq-update.js — التطبيقُ يُحدِّث نفسَه، ولا يُطلَب من موظفٍ مسحُ بياناتِ
// متصفّحه.
//
// ما كان قائمًا قبلَ هذا الملفّ: تسجيلُ عامل الخدمة و skipWaiting و
// clients.claim وفحصٌ دوريٌّ للنسخة — كلُّه في الحزمة المبنيّة. وكان ينجح
// في الحالة السهلة ويقف في الصعبة:
//   · المحاولةُ **واحدة**: يُعلَّم في sessionStorage أنّ هذه النسخةَ
//     أُعيد التحميلُ لأجلها قبلَ التأكّد من نجاحه. فإن عادت الصفحةُ من
//     ذاكرةِ العامل كما هي — وهو ما يقع لأنّ معالجَ التنقّل يخدم المحفوظَ
//     أوّلًا — بقي صاحبُها على القديم إلى الأبد، ولا سبيلَ إلّا مسحُ
//     بياناتِ المتصفّح بيده. وهذا ما اشتُكي منه على الآيفون.
//   · ولا شيءَ **يُرى**: التحديثُ صامتٌ ينتظر غيابَ التطبيق أو سكونًا
//     تسعين ثانية. فمن بقي يعمل لا يُحدَّث ولا يعلم أنّ تحديثًا ينتظر.
//
// فهذا الملفّ يستبدل `window.SQ_markUpdate` بتصعيدٍ من ثلاثِ درجات:
//   ١) إعادةُ تحميلٍ بعد إيقاظِ العامل (الحالةُ السهلة).
//   ٢) لم تنفع؟ تُمسح مخازنُ القشرةِ والأصول ثمّ تُعاد — ويبقى مخزنُ
//      الثابتِ (الخطوط ومحرّك العرض، ١٫٥ م.ب) فلا يُنزَّل من جديد.
//   ٣) ولا هذه؟ يُلغى تسجيلُ العامل وتُمسح المخازنُ كلُّها ثمّ تُعاد —
//      فلا وسيطَ بين الصفحةِ والخادم أصلًا.
// وعدّادُ المحاولات في localStorage لا sessionStorage: التطبيقُ المثبَّت
// على iOS يُستعاد بجلسةٍ جديدةٍ أحيانًا، فيضيع العدّادُ وتعود الحلقة.
//
// ⚠️ ملفٌّ مستقلٌّ يُحقَن من src/server.js كإخوته: الحزمةُ مبنيّةٌ بلا
//    مصدر، وما يُكتب فيها يضيع يومَ تُعاد بناؤها.
// ===========================================================================
(function () {
  "use strict";
  if (window.SQ_UPDATE_V2) return;
  window.SQ_UPDATE_V2 = true;

  var TRY = "sq.upd";           // {v:النسخةُ المطلوبة, n:كم محاولةً جرت}
  var LAST = "sq.updAt";        // متى كانت آخرُ إعادةِ تحميلٍ تلقائيّة
  var LOADED = Date.now();
  var MAX = 3;                  // بعدَها لا إعادةَ تحميلٍ تلقائيّة: شريطٌ فقط
  var IDLE = 90000;             // سكونٌ يُعَدُّ فراغًا من العمل
  var BAR_AFTER = 20000;        // متى يُرى الشريطُ لمن يعمل ولا يسكن
  var POLL = 5 * 60 * 1000;

  var live = "";                // نسخةُ الخادم
  var pending = false;
  var since = 0;
  var act = Date.now();
  var busy = false;

  function build() { return String(window.SQ_BUILD || ""); }
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  // ⚠️ عدّادٌ واحدٌ يحمل النسخةَ معه، لا مفتاحٌ لكلِّ نسخة: الحزمةُ تنادي
  //    بلا رقم وعاملُ الخدمة ينادي برقم، فمفتاحان مختلفان يُبقيان العدّادَ
  //    على واحدٍ أبدًا — فلا يقع تصعيدٌ ولا ينتهي الأمر.
  function state() { try { return JSON.parse(get(TRY) || "{}") || {}; } catch (e) { return {}; } }
  function tries(v) { var s = state(); return s.v === v ? Number(s.n || 0) : 0; }
  function bump(v, n) { set(TRY, JSON.stringify({ v: v, n: n })); }

  ["click", "keydown", "input", "touchstart", "scroll"].forEach(function (ev) {
    window.addEventListener(ev, function () { act = Date.now(); }, { passive: true });
  });
  function typing() {
    var a = document.activeElement;
    return !!(a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable));
  }

  // ══ الشريط ═══════════════════════════════════════════════════════════
  // ⚠️ يُقاس موضعُه من شريط التبويبات نفسِه لا برقمٍ منسوخ: القشرةُ عمودٌ
  //    بعرض ٤٤٠ وشريطُ تبويباتٍ مثبَّتٌ أسفلَه، ولو وُضع الشريطُ فوقه
  //    لحجب «حسابي».
  function tabBarGap() {
    var gap = 12;
    try {
      var all = document.querySelectorAll("div,nav,footer");
      for (var i = 0; i < all.length; i++) {
        var s = window.getComputedStyle(all[i]);
        if (s.position !== "fixed" || s.bottom !== "0px") continue;
        var h = all[i].offsetHeight;
        if (h > 40 && h < 120) { gap = h + 10; break; }
      }
    } catch (e) {}
    return gap;
  }

  function hideBar() {
    var b = document.getElementById("sq-update-bar");
    if (b && b.parentNode) b.parentNode.removeChild(b);
  }

  function showBar() {
    if (document.getElementById("sq-update-bar")) return;
    if (!document.body) return;
    var d = document.createElement("div");
    d.id = "sq-update-bar";
    d.setAttribute("dir", "rtl");
    d.style.cssText = "position:fixed;left:12px;right:12px;bottom:" + tabBarGap() + "px;"
      + "max-width:416px;margin:0 auto;z-index:2147483000;background:#1B1B1B;color:#fff;"
      + "border-radius:14px;padding:11px 13px;display:flex;align-items:center;gap:10px;"
      + "box-shadow:0 8px 28px rgba(0,0,0,.32);font-size:13.5px;"
      + "font-family:'IBM Plex Sans Arabic','Segoe UI',Tahoma,sans-serif";
    var t = document.createElement("div");
    t.style.cssText = "flex:1;min-width:0;line-height:1.5";
    t.textContent = "يوجد تحديثٌ للتطبيق";
    var a = document.createElement("button");
    a.type = "button";
    a.textContent = "تحديث الآن";
    a.style.cssText = "flex:0 0 auto;background:#C9A227;color:#1B1B1B;border:none;"
      + "border-radius:9px;padding:8px 13px;font-weight:800;font-size:13px;cursor:pointer;"
      + "font-family:inherit";
    a.onclick = function () { t.textContent = "جارٍ التحديث…"; a.disabled = true; apply(true); };
    var x = document.createElement("button");
    x.type = "button";
    x.textContent = "✕";
    x.setAttribute("aria-label", "لاحقًا");
    x.style.cssText = "flex:0 0 auto;background:none;border:none;color:#ffffff9c;"
      + "font-size:15px;cursor:pointer";
    x.onclick = hideBar;
    d.appendChild(t); d.appendChild(a); d.appendChild(x);
    document.body.appendChild(d);
  }

  // ══ التطبيقُ الفعليّ للتحديث ══════════════════════════════════════════
  function apply(force) {
    if (busy) return;
    // ⚠️ مكبحُ الدوران: إعادةُ تحميلٍ تلقائيّةٌ واحدةٌ كلَّ نصف دقيقة على
    //    الأكثر، ولا شيءَ في أوّل خمس ثوانٍ من عمر الصفحة. فأيُّ خللٍ في
    //    كشف النسخة يُنتج شريطًا يُنتظر، لا صفحةً تدور على نفسها. والزرُّ
    //    (force) لا يُكبَح: الضاغطُ عليه يعلم ما يفعل.
    var now = Date.now();
    if (!force) {
      if (now - LOADED < 5000) return;
      var last = Number(get(LAST) || 0);
      if (last && now - last < 30000) { showBar(); return; }
    }
    var v = live || state().v || "new";
    var n = tries(v) + 1;
    if (n > MAX && !force) { showBar(); return; }
    set(LAST, String(now));
    busy = true;
    bump(v, n);
    var reg = null;
    var p = (navigator.serviceWorker && navigator.serviceWorker.getRegistration
      ? navigator.serviceWorker.getRegistration() : Promise.resolve(null))
      .catch(function () { return null; })
      .then(function (r) {
        reg = r;
        if (!r) return null;
        if (r.waiting) { try { r.waiting.postMessage("SKIP_WAITING"); } catch (e) {} }
        return r.update().catch(function () {});
      })
      .then(function () {
        if (n < 2 || !window.caches) return null;
        // الدرجةُ ٢ فما فوق: تُمسح القشرةُ والأصولُ وقراءاتُ الواجهة.
        // والثابتُ (الخطوط ومحرّك عرض المستندات) يُمسح في الدرجة ٣ وحدَها.
        return caches.keys().then(function (ks) {
          return Promise.all(ks.filter(function (k) {
            return n >= 3 || k.indexOf("static-") !== 0;
          }).map(function (k) { return caches.delete(k); }));
        }).catch(function () {});
      })
      .then(function () {
        if (n < 3 || !reg) return null;
        return reg.unregister().catch(function () {});
      })
      .catch(function () {});
    p.then(function () {
      try { sessionStorage.setItem("sq.silentUpdate", "1"); } catch (e) {}
      setTimeout(function () { location.reload(); }, 60);
    });
  }

  function maybe() {
    if (!pending) return;
    if (document.visibilityState === "hidden") return apply();
    if (!typing() && Date.now() - act > IDLE) return apply();
    if (since && Date.now() - since > BAR_AFTER) showBar();
  }

  // تُستدعى من الحزمة ومن عامل الخدمة ومن الفحص هنا — وهي الآن المسار
  // الوحيد: نسخةُ الحزمة من هذه الدالّة تُستبدَل بهذه.
  window.SQ_markUpdate = function (v) {
    if (typeof v === "string" && v) live = v;
    if (!pending) since = Date.now();
    pending = true;
    maybe();
  };

  // ══ الفحص ════════════════════════════════════════════════════════════
  // /api/health عامٌّ وخفيفٌ ولا يُخزَّن في عامل الخدمة — فلا يحتاج جلسةً
  // ولا يُقرأ من ذاكرةٍ قديمة فيكذب.
  function check() {
    if (busy) return;
    fetch("/api/health", { cache: "no-store", credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var v = j && j.version;
        if (!v) return;
        live = v;
        if (build() && v === build()) {
          del(TRY);                     // وصلت النسخةُ: يُنسى عدّادُها
          pending = false;
          hideBar();
          return;
        }
        if (!build()) return;           // حزمةٌ بلا رقم: لا يُقاس عليها
        window.SQ_markUpdate(v);
      })
      .catch(function () {});
  }

  // ══ إيقاظُ الفحص ══════════════════════════════════════════════════════
  function wake() {
    if (document.visibilityState !== "visible") return;
    // ⚠️ يُعاد وعدُ update() ولا يُترك: `.then(r => r.update())` بلا return
    //    يُسقط رفضَ الوعد خارج السلسلة، فيصل الخادمَ بلاغُ
    //    «unhandledrejection: newestWorker is null» من كلّ جهاز — رآه سجلُّ
    //    العميل على آيباد مرارًا. وسفاري يرفضها حين لا يجد عاملًا جديدًا.
    try {
      navigator.serviceWorker && navigator.serviceWorker.getRegistration()
        .then(function (r) { return r && r.update(); })
        .catch(function () {});
    } catch (e) {}
    check();
  }
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("pageshow", wake);     // عودةٌ من ذاكرة الصفحات على iOS
  window.addEventListener("focus", wake);
  setInterval(function () { if (document.visibilityState === "visible") wake(); }, POLL);
  setInterval(maybe, 5000);
  setTimeout(check, 2500);

  // عاملُ الخدمة يرى الجديدَ قبل الصفحة: معالجُ التنقّل يَخدم المحفوظَ
  // ويجلب الطازجَ خلفَه، فيقارن الرقمين ويُبلِّغ.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", function (e) {
      var d = e && e.data;
      // ⚠️ يُقارَن الرقمُ قبل التعليم: العاملُ يُبلِّغ عند **كلِّ** تنقّل،
      //    ولو عُدَّ كلُّ بلاغٍ تحديثًا لدارت الصفحةُ على نفسها بلا نهاية.
      //    وقعت في الفحص: إعادةُ تحميلٍ تلو إعادةٍ حتى شُلَّت الصفحة.
      if (d === "RELOAD") { check(); return; }   // يسأل الخادمَ ثمّ يقرّر
      if (d && d.sq === "new-build") {
        var v = String(d.v || "");
        if (v && build() && v !== build()) window.SQ_markUpdate(v);
      }
    });
  }
})();
