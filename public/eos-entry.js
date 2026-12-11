// ===========================================================================
// eos-entry.js — فتحُ حاسبة نهاية الخدمة طبقةً داخل التطبيق.
//
// ⚠️ طبقةٌ لا صفحة: الانتقالُ إلى /eos يُخرج الموظفَ من قشرة التطبيق —
//    يختفي شريطُ التبويبات فتبدو موقعًا آخر. والطبقةُ تُقصَر على **جوف**
//    القشرة: تحت الشريط العلويّ، وفوق السفليّ، وفي عرض عمودِه — وتُقاس من
//    الشريطين أنفسِهما لا بأرقامٍ منسوخةٍ من الحزمة (فالحزمةُ تتبدّل).
//    وهذا هو النمطُ القائم في schedule-entry.js، ومكرَّرٌ هنا عمدًا:
//    ذاك ملفٌّ مغلقٌ على نفسِه (IIFE) ولا يُصدِّر قياساته.
// ===========================================================================
(function () {
  "use strict";

  var OV = "sq-eos-overlay";

  function findNav() {
    var all = document.body.getElementsByTagName("div");
    for (var i = all.length - 1; i >= 0; i--) {
      var n = all[i], s;
      if (n.offsetHeight < 34 || n.offsetHeight > 130) continue;
      if (n.textContent.indexOf("الرئيسية") < 0) continue;
      try { s = getComputedStyle(n); } catch (e) { continue; }
      if (s.position === "fixed" && parseInt(s.bottom, 10) === 0) return n;
    }
    return null;
  }

  // الشريطُ العلويُّ يُعرَف بنصّه لا بهندسته — وهو «مرحبًا بك».
  function findTopBar() {
    var all = document.body.getElementsByTagName("div");
    for (var i = 0; i < all.length; i++) {
      var n = all[i], s, r;
      if (n.offsetHeight < 40 || n.offsetHeight > 160) continue;
      if (n.textContent.indexOf("مرحبًا بك") < 0) continue;
      try { s = getComputedStyle(n); } catch (e) { continue; }
      if (s.position !== "sticky" && s.position !== "fixed") continue;
      r = n.getBoundingClientRect();
      if (r.top < -1 || r.top > 2 || r.width < 120 || r.bottom < 36) continue;
      return n;
    }
    return null;
  }

  // داكنٌ أم فاتح؟ من خلفية التطبيق لا من تفضيل النظام.
  function themeOf() {
    var c = "";
    try { c = getComputedStyle(document.body).backgroundColor || ""; } catch (e) { return "light"; }
    var m = c.match(/(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
    if (!m) return "light";
    return ((0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]) / 255) < 0.5 ? "dark" : "light";
  }

  function closeEos() {
    var ov = document.getElementById(OV);
    if (ov) ov.remove();
    try { document.body.style.overflow = document.body.__sqEosOvf || ""; } catch (e) { /* لا يضرّ */ }
  }

  function openEos() {
    if (document.getElementById(OV)) return;
    var nav = findNav(), bar = findTopBar();
    var navH = nav ? nav.offsetHeight : 0;
    var topH = bar ? Math.round(bar.getBoundingClientRect().bottom) : 0;
    var z = 900;
    try {
      var nz = nav ? parseInt(getComputedStyle(nav).zIndex, 10) : 0;
      if (nz > 1) z = nz - 1;
      var bz = bar ? parseInt(getComputedStyle(bar).zIndex, 10) : 0;
      if (bz > 1 && bz - 1 < z) z = bz - 1;
    } catch (e) { /* يبقى الافتراضيّ */ }
    var bg = "#FAFAFA";
    try { bg = getComputedStyle(document.body).backgroundColor || bg; } catch (e) { /* كذلك */ }
    var ref = nav || bar;
    var box = ref ? ref.getBoundingClientRect() : null;

    var ov = document.createElement("div");
    ov.id = OV;
    ov.style.cssText = "position:fixed;top:" + topH + "px;bottom:" + navH
      + "px;z-index:" + z + ";background:" + bg
      + (box && box.width > 80
        ? ";left:" + Math.round(box.left) + "px;width:" + Math.round(box.width) + "px"
        : ";left:0;right:0")
      + ";display:flex;flex-direction:column";

    // ⚠️ رأسٌ واحدٌ كرؤوس التطبيق: سهمُ رجوعٍ وعنوان. وكان زرَّ «رجوع»
    //    وحدَه، فيصير في الشاشة رأسان — رأسُ «إنهاء الخدمة» من التطبيق
    //    وزرٌّ آخرُ تحته.
    var topRow = document.createElement("div");
    topRow.style.cssText = "display:flex;align-items:center;gap:12px;padding:14px 16px;"
      + "border-bottom:1px solid rgba(128,128,128,.22);flex-shrink:0";
    var back = document.createElement("button");
    back.type = "button";
    back.textContent = "›";                 // سهمٌ إلى اليمين — رجوعُ العربية
    back.setAttribute("aria-label", "رجوع");
    back.style.cssText = "width:36px;height:36px;border-radius:12px;cursor:pointer;"
      + "border:none;background:rgba(128,128,128,.14);color:inherit;font-size:20px;"
      + "line-height:1;font-family:inherit;display:flex;align-items:center;"
      + "justify-content:center;flex:0 0 auto";
    back.addEventListener("click", closeEos);
    var ttl = document.createElement("div");
    ttl.textContent = "إنهاء الخدمة";
    ttl.style.cssText = "font-size:17px;font-weight:800;flex:1;min-width:0";
    topRow.appendChild(back);
    topRow.appendChild(ttl);

    var fr = document.createElement("iframe");
    fr.src = "/eos?embed=1&theme=" + themeOf();
    fr.setAttribute("title", "حاسبة مكافأة نهاية الخدمة");
    fr.style.cssText = "width:100%;flex:1;border:0;display:block";

    ov.appendChild(topRow);
    ov.appendChild(fr);
    document.body.appendChild(ov);
    try {
      document.body.__sqEosOvf = document.body.style.overflow || "";
      document.body.style.overflow = "hidden";
    } catch (e) { /* لا يضرّ */ }

    // ضغطُ تبويبٍ في الشريط يُغلق الطبقة: الشريطُ فوقها، ولولا ذلك لانتقل
    // التطبيقُ خلفها بلا أن يُرى.
    if (nav && !nav.__sqEosBound) {
      nav.__sqEosBound = true;
      nav.addEventListener("click", function () { closeEos(); }, true);
    }
    window.addEventListener("popstate", closeEos);
  }

  // ⚠️ تُنتظر قشرةُ التطبيق قبل القياس: الضغطُ قد يسبق رسمَ الشريطين،
  //    فتُقاس الطبقةُ على لا شيءٍ وتغطّي الشاشةَ كلَّها.
  window.SQ_openEos = function () {
    var tries = 0;
    (function again() {
      if (document.getElementById(OV) || findNav() || ++tries > 25) { openEos(); return; }
      setTimeout(again, 200);
    })();
  };
})();
