// ===========================================================================
// sq-truth.js — الشاشةُ لا تقول «لا توجد طلبات» وعلى الخادم ٧٦ طلبًا.
//
// الشكوى (تقريرُ الفحص، ٢٦ ديسمبر ٢٠٢٦): «الواجهة تعرض بيانات فارغة كأنها
// حقيقية عند بطء الخادم. إذا تجاوز الخادم ٨ ثوانٍ تظهر «لا توجد طلبات»
// و«لا إشعارات جديدة» رغم وجود ٧٦ طلبًا على الخادم، وسجل الإجازات يبقى
// على «جارٍ التحميل». المفروض رسالة تعذّر التحميل مع «إعادة المحاولة»،
// أو آخر بيانات محفوظة مع تاريخها.»
//
// والسببُ في الحزمة نفسِها، وهو سطرٌ واحد:
//
//     G0 = async u0 => { try { return await this._call(u0) } catch { return null } }
//     R0 = t0 => t0 && Array.isArray(t0.records) ? t0.records : []
//
// فكلُّ عطلٍ — انقطاعُ شبكةٍ، أو مهلةٌ انتهت، أو ٥٠٠ من الخادم — يُبتلع
// ويصير `null`، و`null` يصير `[]`، و`[]` تُرسَم «لا توجد طلبات». فالشاشةُ
// **تُخبر عن الحقيقة** وهي لا تعرفها. والموظفُ يُصدِّقها، فيرفع طلبًا
// ثانيًا، أو يظنّ أنّ طلبَه ضاع.
//
// وهذا الملفّ يفصل بين «لا شيء» و«لم أعرف»:
//
//   ١) كلُّ إقلاعٍ ناجحٍ يُحفَظ على الجهاز بتاريخه.
//   ٢) فإن تعذّر الإقلاعُ بعدها، رُدَّ المحفوظُ **بدل الفراغ** — فتُرسَم
//      بياناتٌ حقيقيّةٌ معلومٌ قِدَمُها، ويُقال في شريطٍ ظاهرٍ متى حُفظت.
//   ٣) وإن لم يكن محفوظٌ أصلًا، لم يُختلَق شيء: شريطٌ أحمرُ يقول «تعذّر
//      تحميل البيانات» وفيه «إعادة المحاولة» — ولا فراغَ كاذب.
//   ٤) وأيُّ نداءٍ آخرَ يسقط (سجلُّ الإجازات الذي يبقى على «جارٍ التحميل»)
//      يرفع الشريطَ نفسَه، فيعرف صاحبُ الجهاز أنّ العطلَ في الطريق لا في
//      بياناته.
//
// ⚠️ والمحفوظُ تحت `sq.boot.` عمدًا: `sq-wipe.js` يمسح كلَّ ما بدأ بهذا
//    عند الخروج وعند تبدُّل المستخدم. فلا يرث موظفٌ بياناتِ من قبله على
//    جهازٍ مشترك — وهو ضمانٌ قائمٌ لا أخترع له بديلًا.
//
// ⚠️ ولا يُمسّ جسمُ ردٍّ ناجح: يُقرأ من **نسخةٍ** (res.clone)، ويُمرَّر
//    الأصلُ كما هو. والتبديلُ لا يقع إلّا حين يسقط النداءُ فعلًا.
//
// ⚠️ ولا شأنَ له بصفحة المبيعات ولا بنقاط البيع: مدخلُه في صفحة التطبيق
//    وحدَها، ولا يلمس إلّا `/api/home`.
// ===========================================================================
(function () {
  "use strict";
  if (window.SQ_TRUTH) return;
  window.SQ_TRUTH = true;
  if (typeof window.fetch !== "function") return;

  // ══ المفتاح ════════════════════════════════════════════════════════
  // ⚠️ وخارجَ نطاق `sq.boot.` عمدًا، وقد قِيس: كلُّ ما يبدأ بذلك النطاق
  //    تكنسه مَكانسُ عامّةٌ في ثلاثة مواضع — `Sq9wipe` عند الدخول،
  //    و`dropBoot` في sq-fresh بعد كلِّ كتابة، ونسخةٌ مضمّنةٌ في الحزمة
  //    نفسِها. فجُرِّب `sq.boot.truth` ثمّ `sq.boot.truth.<login>`
  //    فاختفى كلاهما خلال ثانيتين من إعادة التحميل — رآه الفحصُ في
  //    المتصفّح. ونسخةُ الطوارئ ليست مخزونَ إقلاعٍ يُجدَّد، بل آخرُ ما
  //    نعرفه حين لا نعرف شيئًا: لا تُكنَس مع ما يُكنَس.
  //
  // ⚠️ وصاحبُها **بداخلها** لا في اسمها: لحظةَ الحفظ قد لا يكون
  //    `sharqia_login` قد كُتب بعد، فاسمٌ مركَّبٌ يُحفَظ بواحدٍ ويُمسَح
  //    بآخر. فـ`sq-wipe` يقرؤها ويمسحها لغير صاحبها وعند الخروج،
  //    وهذه الطبقةُ ترفض أن تعرض ما ليس لصاحب الجلسة.
  var KEY = "sq.snap";

  function whoami() {
    try {
      var v = localStorage.getItem("sharqia_login") || "";
      return String(v).replace(/^"|"$/g, "").trim();
    } catch (e) { return ""; }
  }
  var HOME = /\/api\/home(\?|$)/;
  var API = /\/api\//;
  // نداءاتٌ سقوطُها ليس عطلًا يُعلَن: الاستطلاعُ الدوريُّ يسقط بسقوط
  // الشبكة لحظةً ثمّ يعود، ومفتاحُ الإشعارات يُطلب ولا يُنتظر.
  var QUIET = /\/api\/(push|health|version|build|notifications)(\/|\?|$)/;

  // ══ ما يُحفَظ ══════════════════════════════════════════════════════
  // ⚠️ والحجمُ محسوب: الإقلاعُ فيه «فريقي» (حتى ٥٠٠ موظّف) وسجلُّ الحضور،
  //    فقد يتجاوز حصّةَ المتصفّح. فإن ضاقت، حُذفت الأثقلُ وأُعيدت المحاولةُ
  //    مرّةً — ومخزونٌ ناقصٌ خيرٌ من لا مخزون.
  var HEAVY = ["attendanceLog", "attendanceMonitor", "team", "users"];

  function save(data) {
    var payload = { at: Date.now(), login: whoami(), data: data };
    try {
      localStorage.setItem(KEY, JSON.stringify(payload));
      return;
    } catch (e) { /* الحصّةُ ضاقت */ }
    try {
      var light = {};
      Object.keys(data || {}).forEach(function (k) {
        if (HEAVY.indexOf(k) < 0) light[k] = data[k];
      });
      localStorage.setItem(KEY, JSON.stringify({ at: payload.at,
        login: payload.login, data: light, trimmed: true }));
    } catch (e2) {
      try { localStorage.removeItem(KEY); } catch (e3) { /* لا يضرّ */ }
    }
  }

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (!v || !v.data || typeof v.at !== "number") return null;
      // ⚠️ ولا يُعرَض محفوظُ غيرِه: جهازٌ يتناوبه اثنان لا يرث أحدُهما
      //    بياناتِ الآخر ولو تأخّر `sq-wipe` لحظة.
      var me = whoami();
      if (v.login && me && v.login !== me) return null;
      return v;
    } catch (e) { return null; }
  }

  /** ختمُ الصاحب متأخّرًا: نسخةٌ حُفظت قبل أن يُكتب اسمُ الداخل تُختَم
   *  الآن — فلا تبقى بلا اسمٍ أكثرَ من فتحةٍ واحدة، و`sq-wipe` يعرف
   *  لمن هي حين يبدّل الجهازُ صاحبَه. */
  (function stampOwner() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return;
      var v = JSON.parse(raw);
      var me = whoami();
      if (!v || v.login || !me) return;
      v.login = me;
      localStorage.setItem(KEY, JSON.stringify(v));
    } catch (e) { /* لا يضرّ */ }
  }());

  // ══ متى حُفظ — بالعربيّة، نسبيًّا ومطلقًا معًا ═══════════════════════
  function two(n) { return (n < 10 ? "0" : "") + n; }

  function whenText(at) {
    var d = new Date(at);
    var clock = two(d.getHours()) + ":" + two(d.getMinutes());
    var mins = Math.max(0, Math.round((Date.now() - at) / 60000));
    var ago;
    if (mins < 1) ago = "الآن";
    else if (mins === 1) ago = "قبل دقيقة";
    else if (mins === 2) ago = "قبل دقيقتين";
    else if (mins < 60) ago = "قبل " + mins + " دقيقة";
    else {
      var hrs = Math.round(mins / 60);
      if (hrs === 1) ago = "قبل ساعة";
      else if (hrs === 2) ago = "قبل ساعتين";
      else if (hrs < 24) ago = "قبل " + hrs + " ساعات";
      else {
        var days = Math.round(hrs / 24);
        ago = days === 1 ? "أمس" : "قبل " + days + " أيّام";
      }
    }
    var sameDay = d.toDateString() === new Date().toDateString();
    return (sameDay ? clock : (two(d.getDate()) + "/" + two(d.getMonth() + 1)
      + " " + clock)) + " · " + ago;
  }

  // ══ الشريط ═════════════════════════════════════════════════════════
  // ⚠️ بألوانٍ صريحةٍ للخلفية والنصّ معًا: شكوى «تعليم الكل مقروء» كانت
  //    نصًّا أبيضَ على خلفيةٍ بيضاء — لونٌ وُرِّث من السمة. فلا يُورَّث هنا
  //    شيء، ويُقرأ الشريطُ في الوضعين الفاتح والداكن سواء.
  var BAR_ID = "sq-truth-bar";

  function refresh() {
    try {
      if (typeof window.SQ_navFn === "function") {
        window.SQ_navFn({ name: "refresh" });
        return true;
      }
    } catch (e) { /* الحزمةُ لم تُركَّب بعد */ }
    return false;
  }

  function hideBar() {
    barKind = "";
    var el = document.getElementById(BAR_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  // ⚠️ والخبرُ المفصَّل لا يُزاحمه المجمَل: الإقلاعُ يسقط فيُرفع شريطُ
  //    «هذه بياناتٌ محفوظةٌ منذ كذا»، ثمّ يسقط نداءٌ آخرُ بعده فيرفع
  //    «تعذّر تحميل البيانات» فيمحو ما هو أنفعُ منه. فالأوّلُ يبقى.
  var barKind = "";

  function showBar(kind, text) {
    if (!document.body) return;
    if (kind === "down" && barKind === "stale"
        && document.getElementById(BAR_ID)) return;
    barKind = kind;
    var warm = kind === "stale";
    var el = document.getElementById(BAR_ID);
    if (!el) {
      el = document.createElement("div");
      el.id = BAR_ID;
      el.setAttribute("role", "status");
      el.setAttribute("dir", "rtl");
      el.style.cssText = [
        "position:fixed", "top:0", "left:0", "right:0",
        "z-index:2147483000", "padding:9px 12px",
        "font:600 13px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif",
        "display:flex", "gap:10px", "align-items:center",
        "box-shadow:0 2px 10px rgba(0,0,0,.18)",
      ].join(";");
      document.body.appendChild(el);
    }
    el.style.background = warm ? "#fde68a" : "#fecaca";
    el.style.color = warm ? "#78350f" : "#7f1d1d";
    el.style.borderBottom = "1px solid " + (warm ? "#f59e0b" : "#ef4444");

    el.textContent = "";
    var msg = document.createElement("span");
    msg.style.cssText = "flex:1;min-width:0";
    msg.textContent = text;
    el.appendChild(msg);

    var again = document.createElement("button");
    again.type = "button";
    again.textContent = "إعادة المحاولة";
    again.style.cssText = [
      "flex:0 0 auto", "border:0", "border-radius:8px",
      "padding:6px 12px", "cursor:pointer",
      "font:600 13px system-ui,-apple-system,'Segoe UI',sans-serif",
      "background:" + (warm ? "#78350f" : "#7f1d1d"), "color:#fff",
    ].join(";");
    again.addEventListener("click", function () {
      again.disabled = true;
      again.textContent = "جارٍ…";
      if (!refresh()) location.reload();
      setTimeout(function () {
        again.disabled = false;
        again.textContent = "إعادة المحاولة";
      }, 6000);
    });
    el.appendChild(again);

    var close = document.createElement("button");
    close.type = "button";
    close.setAttribute("aria-label", "إخفاء");
    close.textContent = "✕";
    close.style.cssText = [
      "flex:0 0 auto", "border:0", "background:transparent", "cursor:pointer",
      "font-size:15px", "padding:4px 6px", "color:inherit", "opacity:.75",
    ].join(";");
    close.addEventListener("click", hideBar);
    el.appendChild(close);
  }

  // ══ لفُّ النداء ════════════════════════════════════════════════════
  var orig = window.fetch;
  window.fetch = function (input, init) {
    var url, method;
    try {
      url = typeof input === "string" ? input
        : (input && typeof input.url === "string" ? input.url : "");
      method = String((init && init.method)
        || (input && input.method) || "GET").toUpperCase();
    } catch (e) { return orig.apply(this, arguments); }

    if (method !== "GET" || !API.test(url)) return orig.apply(this, arguments);

    var isHome = HOME.test(url);
    var quiet = QUIET.test(url);
    var out;
    try { out = orig.apply(this, arguments); }
    catch (e) { out = Promise.reject(e); }

    return out.then(function (res) {
      if (res && res.ok) {
        // ⚠️ وعاملُ الخدمة قد يردُّ محفوظَه بحالة 200 حين تنتهي مهلتُه
        //    (ثلاثون ثانيةً للإقلاع، ثمانٍ لغيره) — فيبدو طازجًا وليس به.
        //    فيَسِمُه بـ`X-SQ-Stale` ونقرؤه هنا: شريطٌ بتاريخه، ولا يُحفَظ
        //    على أنّه آخرُ قراءةٍ ناجحة.
        var swStale = null;
        try { swStale = res.headers && res.headers.get("X-SQ-Stale"); }
        catch (e) { /* ردٌّ بلا ترويسات */ }
        if (swStale) {
          var when = Date.parse(swStale);
          showBar("stale", "تعذّر الوصولُ إلى الخادم. هذه نسخةٌ محفوظةٌ على "
            + "الجهاز" + (when ? " — " + whenText(when) : "") + ".");
          return res;
        }
        if (isHome) {
          hideBar();
          try {
            res.clone().json().then(function (j) {
              // ⚠️ والناقصُ لا يُحفَظ على أنّه كامل: قسمٌ تعذّر على الخادم
              //    يأتي فارغًا، فلو حُفظ لصار هو «آخرَ بياناتٍ محفوظة».
              if (j && !(j.partial && j.partial.length)) save(j);
              if (j && j.partial && j.partial.length) {
                showBar("stale", "تعذّر تحميلُ بعض البيانات من الخادم ("
                  + j.partial.length + " قسمًا). ما تراه قد يكون ناقصًا.");
              }
            }).catch(function () { /* ليس JSON */ });
          } catch (e) { /* لا يمسّ النداء */ }
        }
        return res;
      }
      // ردٌّ وصل وليس ناجحًا. و٤٠١ ليست عطلًا: الجلسةُ انتهت، ولها
      // علاجُها في الحزمة (تُعيد إلى شاشة الدخول).
      if (res && (res.status === 401 || res.status === 403)) return res;
      return fallback(isHome, quiet, res && res.status) || res;
    }, function (err) {
      var sub = fallback(isHome, quiet, 0);
      if (sub) return sub;
      throw err;
    });
  };

  /** بديلٌ صادق: المحفوظُ إن وُجد، وإلّا شريطٌ يقول الحقيقةَ ولا يُختلق. */
  function fallback(isHome, quiet, status) {
    if (!isHome) {
      if (!quiet) {
        showBar("down", "تعذّر تحميلُ البيانات من الخادم"
          + (status ? " (" + status + ")" : "") + ".");
      }
      return null;                      // لا يُختلَق ردٌّ لما لا نحفظه
    }
    var kept = load();
    if (!kept) {
      showBar("down", "تعذّر تحميلُ البيانات من الخادم"
        + (status ? " (" + status + ")" : "")
        + "، ولا توجد نسخةٌ محفوظةٌ على هذا الجهاز.");
      return null;
    }
    showBar("stale", "تعذّر الوصولُ إلى الخادم. هذه آخرُ بياناتٍ محفوظة — "
      + whenText(kept.at) + (kept.trimmed ? " (ناقصة)" : "") + ".");
    var body;
    try {
      var copy = {};
      Object.keys(kept.data).forEach(function (k) { copy[k] = kept.data[k]; });
      copy.partial = [];
      copy.stale = Object.keys(kept.data);
      copy.savedAt = kept.at;
      copy.fromDevice = true;
      body = JSON.stringify(copy);
    } catch (e) { return null; }
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
})();
