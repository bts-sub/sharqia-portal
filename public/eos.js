// ===========================================================================
// eos.js — حاسبةُ مكافأة نهاية الخدمة (نظام العمل السعودي)
//
// ⚠️ تقديرٌ لا قرار: المبلغُ النهائيَّ تحدّده الموارد البشرية. وهذا مكتوبٌ
//    في الشاشة لا في التعليق وحدَه.
// ⚠️ ولا تُرسل شيئًا ولا تحفظ شيئًا: الأجرُ بيانٌ حسّاس. يُكتب، ويُحسب في
//    المتصفّح، ويزول بإغلاق الشاشة. لا نداءَ كتابةٍ واحدًا في هذا الملفّ.
// ===========================================================================
(function () {
  "use strict";

  // ══ الحساب ═══════════════════════════════════════════════════════════
  // يُصدَّر على window ليُفحص آليًّا بالأمثلة المعروفة (tools/eos-check.mjs).

  /** فرقٌ تقويميٌّ بالسنوات والشهور والأيام بين تاريخين. */
  function diffYMD(a, b) {
    var y = b.getFullYear() - a.getFullYear();
    var m = b.getMonth() - a.getMonth();
    var d = b.getDate() - a.getDate();
    if (d < 0) {
      m -= 1;
      d += new Date(b.getFullYear(), b.getMonth(), 0).getDate();
    }
    if (m < 0) { y -= 1; m += 12; }
    return { y: y, m: m, d: d };
  }

  /**
   * مدّةُ الخدمة كما تحسبها «قوى»: يومُ النهاية داخلٌ في المدّة، فالفرقُ
   * يُقاس إلى اليوم الذي يليه.
   * مثال: من ٢٠٢٢-١٢-٠١ إلى ٢٠٢٦-١٢-٠١ ⇒ ٤ سنواتٍ و٠ شهرٍ ويومٌ واحد.
   * ⚠️ وهذه هي المدّةُ المعتمدةُ للعرض وللحساب كليهما — لا واحدةٌ للعرض
   *    وأخرى للحساب، فافتراقُهما هو الذي أخرج فرقًا عن قوى أوّلَ مرّة.
   */
  function serviceYMD(a, b) {
    if (b < a) return { y: 0, m: 0, d: 0 };
    return diffYMD(a, new Date(b.getFullYear(), b.getMonth(), b.getDate() + 1));
  }

  /**
   * السنواتُ العشريّةُ من المدّة — طريقةُ «قوى»:
   *   سنواتٌ كاملة + شهور ÷ ١٢ + أيّام ÷ ٣٦٠
   * ⚠️ لا تُقسَم الأيّامُ كلُّها على ٣٦٥: تلك تُخرج فرقًا عن قوى (٨٠٠٥.٤٨
   *    بدل ٨٠٠٥.٥٦ في مثالِ أربعِ سنواتٍ ويومٍ بأجر ٤٠٠٠).
   */
  function yearsFromYMD(t) {
    return t.y + t.m / 12 + t.d / 360;
  }

  /** الصيغةُ العربيّةُ للعدد: ١ · ٢ · ٣-١٠ · ما بعدها. */
  function arUnit(n, forms) {
    n = Math.abs(n);
    if (n === 2) return forms[1];
    if (n >= 3 && n <= 10) return forms[2];
    if (n > 10) return forms[3];
    return forms[0];
  }
  var YEAR_FORMS = ["سنة", "سنتان", "سنوات", "سنة"];
  var MONTH_FORMS = ["شهر", "شهران", "أشهر", "شهرًا"];
  var DAY_FORMS = ["يوم", "يومان", "أيّام", "يومًا"];

  /** عددٌ ومعدودُه. والمثنّى بلا رقم: «يومان» لا «٢ يومان». */
  function countText(n, forms, shown) {
    if (n === 2) return forms[1];
    return (shown || String(n)) + " " + arUnit(n, forms);
  }

  /** «٤ سنوات و٠ شهر و١ يوم» — من المدّةِ نفسِها لا من حسابٍ ثانٍ. */
  function durText(t) {
    return countText(t.y, YEAR_FORMS) + " و" + countText(t.m, MONTH_FORMS)
      + " و" + countText(t.d, DAY_FORMS);
  }

  /**
   * المادة ٨٤: نصفُ أجرِ شهرٍ عن كلِّ سنةٍ من الخمس الأُوَل، وأجرُ شهرٍ
   * كاملٍ عمّا بعدها. وأجزاءُ السنة بنسبتها — والنسبةُ من yearsFromYMD.
   */
  function article84(years, wage) {
    var f5 = Math.min(years, 5) * 0.5 * wage;
    var aft = Math.max(0, years - 5) * 1 * wage;
    return { first5: f5, after5: aft, full: f5 + aft };
  }

  /**
   * نسبةُ الاستحقاق حسب سبب انتهاء العلاقة.
   * - resign  (المادة ٨٥): أقلُّ من سنتين لا شيء · ٢–٥ ثلثٌ · ٥–١٠ ثلثان
   *   · عشرٌ فأكثر كاملة.
   * - art80: لا مكافأة.
   * - ما عداهما (انتهاءُ المدّة · إنهاءٌ من صاحب العمل · اتفاقُ الطرفين ·
   *   قوّةٌ قاهرة · إنهاءُ العاملةِ بعد زواجٍ أو ولادة — المادة ٨٧): كاملة.
   */
  function entitlement(reason, years) {
    if (reason === "art80") return 0;
    if (reason === "resign") {
      if (years < 2) return 0;
      if (years < 5) return 1 / 3;
      if (years < 10) return 2 / 3;
      return 1;
    }
    return 1;
  }

  /** @returns {{days,years,ymd,first5,after5,full,rate,due}} */
  function computeEos(fromISO, toISO, wage, reason) {
    var a = new Date(fromISO + "T00:00:00");
    var b = new Date(toISO + "T00:00:00");
    var ymd = serviceYMD(a, b);
    // يومُ النهاية محسوبٌ هنا أيضًا، فالعددُ يطابق المدّةَ المعروضة.
    var days = b < a ? 0 : Math.round((b - a) / 86400000) + 1;
    var years = yearsFromYMD(ymd);
    var w = Number(wage) || 0;
    var art = article84(years, w);
    var rate = entitlement(reason, years);
    return {
      days: days, years: years, ymd: ymd, durText: durText(ymd),
      first5: art.first5, after5: art.after5, full: art.full,
      rate: rate, due: art.full * rate,
    };
  }

  window.SQ_EOS = {
    computeEos: computeEos, article84: article84, entitlement: entitlement,
    serviceYMD: serviceYMD, yearsFromYMD: yearsFromYMD, durText: durText,
  };

  // ══ الشاشة ═══════════════════════════════════════════════════════════
  if (typeof document === "undefined" || !document.getElementById) return;
  var root = document.getElementById("app");
  if (!root) return;

  // ⚠️ بلا أرقام موادّ في الأسماء: الموظف يعرف سببَه ولا يعرف رقمَ مادّته،
  //    ورقمٌ في قائمةٍ يجعله يتردّد في اختيار ما يخصّه. والحسابُ خلفَها كما
  //    هو — «فصل بسبب مخالفة» هو المادة ٨٠ بلا مكافأة.
  // ⚠️ و«قوّة قاهرة» أُسقطت من القائمة بطلب المالك، ومفتاحُها باقٍ في
  //    entitlement لطلباتٍ قديمةٍ أو فحصٍ يناديه.
  var REASONS = [
    ["expiry", "انتهاء مدّة العقد"],
    ["employer", "إنهاء من صاحب العمل"],
    ["resign", "استقالة"],
    ["mutual", "اتفاق الطرفين"],
    ["art87w", "إنهاء العاملة للعقد بسبب الزواج أو الولادة"],
    ["art80", "فصل بسبب مخالفة"],
  ];

  var money = function (n) {
    try {
      return new Intl.NumberFormat("ar-EG-u-nu-latn",
        { maximumFractionDigits: 2 }).format(Math.round(n * 100) / 100);
    } catch (e) { return String(Math.round(n * 100) / 100); }
  };
  var todayISO = function () {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0")
      + "-" + String(d.getDate()).padStart(2, "0");
  };

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "class") n.className = attrs[k];
      else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) {
      if (c == null) return;
      n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return n;
  }

  var state = { from: "", to: todayISO(), wage: "", kind: "unlimited", reason: "expiry" };

  function field(label, node, hint) {
    return el("div", { class: "fld" }, [
      el("label", {}, [label]), node,
      hint ? el("div", { class: "hint" }, [hint]) : null,
    ]);
  }

  var errBox = el("div", { class: "err", role: "alert" }, []);

  function validate() {
    var msgs = [];
    if (!state.from) msgs.push("حدّد تاريخ بداية العمل.");
    if (!state.to) msgs.push("حدّد تاريخ نهاية العمل.");
    if (state.from && state.to && state.to <= state.from)
      msgs.push("تاريخ النهاية يجب أن يكون بعد تاريخ البداية.");
    var w = Number(state.wage);
    if (!state.wage || !(w > 0)) msgs.push("اكتب الأجر الشهري الأخير — رقمًا أكبر من صفر.");
    return msgs;
  }

  var out = el("div", {}, []);

  function render() {
    var msgs = validate();
    errBox.textContent = msgs.join(" · ");
    errBox.style.display = msgs.length ? "block" : "none";
    out.textContent = "";
    if (msgs.length) return;

    var r = computeEos(state.from, state.to, Number(state.wage), state.reason);
    var pct = Math.round(r.rate * 100);

    out.appendChild(el("div", { class: "card big" }, [
      el("div", { class: "lbl" }, ["المبلغ المستحق التقديري"]),
      el("div", { class: "amt" }, [money(r.due) + " ريال"]),
      el("div", { class: "sub" }, [
        "مدّة الخدمة: " + r.durText
        + " (" + countText(r.days, DAY_FORMS, money(r.days)) + ")",
      ]),
    ]));

    // ⚠️ بلا تفصيلِ الحساب (الخمسُ الأُوَل وما بعدها وجزءُ السنة): طُلب
    //   رفعُه. والموظفُ يسأل «كم لي؟» لا «كيف حُسبت؟» — والتفصيلُ عند
    //   الموارد البشرية إن نُوزع.
    var rows = [
      ["مدّة الخدمة", r.durText],
      ["نسبةُ الاستحقاق حسب السبب", pct + "%"],
      ["المبلغ المستحق", money(r.due) + " ريال"],
    ];
    if (state.reason === "resign") {
      rows.push(["قاعدةُ الاستقالة",
        r.years < 2 ? "أقلّ من سنتين — لا مكافأة"
          : r.years < 5 ? "من سنتين لأقلّ من خمس — الثلث"
            : r.years < 10 ? "من خمسٍ لأقلّ من عشر — الثلثان" : "عشرٌ فأكثر — كاملة"]);
    }
    if (state.reason === "art80") rows.push(["فصل بسبب مخالفة", "لا تُصرَف مكافأة"]);
    if (state.reason === "force" || state.reason === "art87w")
      rows.push(["الاستحقاق", "مكافأةٌ كاملة"]);

    var tbl = el("div", { class: "card" }, [el("div", { class: "ttl" }, ["الخلاصة"])]);
    rows.forEach(function (x) {
      tbl.appendChild(el("div", { class: "row" }, [
        el("span", { class: "k" }, [x[0]]), el("span", { class: "v" }, [x[1]]),
      ]));
    });
    out.appendChild(tbl);
    out.appendChild(el("div", { class: "note" }, [
      "الحساب تقديري حسب نظام العمل، بطريقة قوى: مدّة الخدمة تشمل يوم "
      + "النهاية، والشهر ٣٠ يومًا. والمبلغ النهائي تحدّده الموارد البشرية.",
    ]));
  }

  var fromI = el("input", { type: "date" });
  var toI = el("input", { type: "date", value: state.to });
  var wageI = el("input", { type: "number", min: "0", step: "0.01", inputmode: "decimal",
    placeholder: "الأساسي + البدلات الثابتة" });
  fromI.addEventListener("input", function () { state.from = fromI.value; render(); });
  toI.addEventListener("input", function () { state.to = toI.value; render(); });
  wageI.addEventListener("input", function () { state.wage = wageI.value; render(); });

  var kindWrap = el("div", { class: "seg" }, [
    ["unlimited", "غير محدّد المدّة"], ["fixed", "محدّد المدّة"],
  ].map(function (k) {
    var b = el("button", { type: "button" }, [k[1]]);
    if (state.kind === k[0]) b.className = "on";
    b.addEventListener("click", function () {
      state.kind = k[0];
      [].forEach.call(kindWrap.children, function (c) { c.className = ""; });
      b.className = "on";
      render();
    });
    return b;
  }));

  var reasonSel = el("select", {}, REASONS.map(function (x) {
    return el("option", { value: x[0] }, [x[1]]);
  }));
  reasonSel.addEventListener("change", function () { state.reason = reasonSel.value; render(); });

  // ⚠️ داخل الطبقة لا عنوانَ كبيرًا هنا: رأسُ الطبقة يحمله (سهمُ رجوعٍ
  //    و«إنهاء الخدمة»)، وعنوانان فوق بعضهما يُقرآن شاشتين. والسطرُ
  //    التحذيريُّ يبقى — هو إقرارٌ لا زينة.
  var EMBED = (function () {
    try { return new URLSearchParams(location.search).get("embed") === "1"; }
    catch (e) { return false; }
  })();

  root.appendChild(el("div", { class: "wrap" }, [
    el("div", { class: "head" }, EMBED ? [
      el("div", { class: "h2" }, ["حسابٌ داخل التطبيق — لا يُرسَل طلبٌ ولا تُحفظ بيانات."]),
    ] : [
      el("div", { class: "h1" }, ["حاسبة مكافأة نهاية الخدمة"]),
      el("div", { class: "h2" }, ["حسابٌ داخل التطبيق — لا يُرسَل طلبٌ ولا تُحفظ بيانات."]),
    ]),
    field("تاريخ بداية العمل", fromI, "يُعبَّأ من ملفّك، ولك تغييره."),
    field("تاريخ نهاية العمل", toI, "الافتراضي اليوم."),
    field("الأجر الشهري الأخير (ريال)", wageI, "الأساسي + البدلات الثابتة."),
    field("نوع العقد", kindWrap),
    field("سبب انتهاء العلاقة", reasonSel),
    errBox,
    out,
  ]));

  // ⚠️ تاريخُ التعيين من ملفّ الموظف نفسِه — قراءةٌ واحدةٌ لا تُحفظ.
  //    والأجرُ لا يُجلَب: لا تُخرجه واجهةُ البوابة أصلًا، ولا أفتح له
  //    بابًا من تلقاء نفسي.
  try {
    fetch("/api/employee/me", { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var hd = j && (j.hireDate || (j.employee && j.employee.hireDate));
        if (hd && !state.from) {
          state.from = String(hd).slice(0, 10);
          fromI.value = state.from;
          render();
        }
      })
      .catch(function () { /* الحاسبةُ تعمل بلا شبكة — يكتب التاريخَ بيده */ });
  } catch (e) { /* كذلك */ }

  // ══ رأسُ الطبقة ═══════════════════════════════════════════════════════
  // ⚠️ رأسٌ واحد: سهمُ رجوعٍ وعنوان «إنهاء الخدمة». وكان رأسان — رأسُ
  //    الشاشة في التطبيق وفوقه زرُّ «رجوع» من الطبقة — ويظهر بينهما شريطٌ
  //    من القائمة تحتها فتبدو بطاقةٌ صفراءُ مقصوصةٌ راكبةً على ما تحتها.
  //
  // ⚠️ ويُصلَح من هنا لا من eos-entry.js وحدَه: المدخلُ يُحمَّل بعنوانٍ يحمل
  //    رقمَ النسخة ويُخزَّن أربعَ ساعات، فمن فتح الحاسبةَ قبل النشر يبقى على
  //    مدخلٍ قديمٍ يرسم «رجوع». والصفحةُ من أصلِ التطبيق نفسِه، فتُصلح رأسَ
  //    حاضنتها مهما كان عمرُه.
  function hostFix() {
    if (!EMBED) return;
    var pd, ov;
    try {
      pd = window.parent && window.parent.document;
      if (!pd || pd === document) return;
      ov = pd.getElementById("sq-eos-overlay");
      if (!ov) return;
    } catch (e) { return; }

    // الطبقةُ تبدأ من تحت الشريط العلويّ مباشرةً — لا شريطَ يظهر تحتها.
    try {
      var all = pd.body.getElementsByTagName("div"), bar = null, i, n, s, rc;
      for (i = 0; i < all.length; i++) {
        n = all[i];
        if (n.offsetHeight < 40 || n.offsetHeight > 160) continue;
        if (n.textContent.indexOf("مرحبًا بك") < 0) continue;
        s = pd.defaultView.getComputedStyle(n);
        if (s.position !== "sticky" && s.position !== "fixed") continue;
        rc = n.getBoundingClientRect();
        if (rc.top < -1 || rc.top > 2 || rc.width < 120) continue;
        bar = n; break;
      }
      if (bar) ov.style.top = Math.max(0, Math.round(bar.getBoundingClientRect().bottom)) + "px";
    } catch (e) { /* يبقى ما قاسه المدخل */ }

    var row = ov.firstElementChild;
    if (!row || row.tagName !== "DIV") return;
    while (row.firstChild) row.removeChild(row.firstChild);
    row.style.cssText = "display:flex;align-items:center;gap:12px;padding:14px 16px;"
      + "border-bottom:1px solid rgba(128,128,128,.22);flex-shrink:0";

    var back = pd.createElement("button");
    back.type = "button";
    back.setAttribute("aria-label", "رجوع");
    back.textContent = "›";                 // سهمٌ إلى اليمين — رجوعُ العربية
    back.style.cssText = "width:36px;height:36px;border-radius:12px;cursor:pointer;"
      + "border:none;background:rgba(128,128,128,.14);color:inherit;font-size:20px;"
      + "line-height:1;font-family:inherit;display:flex;align-items:center;"
      + "justify-content:center;flex:0 0 auto";
    back.addEventListener("click", function () {
      try {
        ov.remove();
        pd.body.style.overflow = pd.body.__sqEosOvf || "";
      } catch (e) { /* لا يضرّ */ }
    });

    var ttl = pd.createElement("div");
    ttl.textContent = "إنهاء الخدمة";
    ttl.style.cssText = "font-size:17px;font-weight:800;flex:1;min-width:0;"
      + "font-family:inherit";

    row.appendChild(back);
    row.appendChild(ttl);
  }
  try { hostFix(); } catch (e) { /* الحاسبةُ تعمل بلا رأسٍ مصلَّح */ }

  render();
})();
