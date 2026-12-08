// ===========================================================================
// nav-url.js — عنوانٌ في الرابط لكلِّ شاشة
//
// ⚠️ لم يكن للشاشات عنوانٌ إطلاقًا: الرابطُ واحدٌ في التطبيق كلِّه. فتحديثُ
//    الصفحة أو مشاركةُ طلبٍ مع مديره تُعيد المستخدمَ إلى الرئيسية — وهو
//    شكوى «الروابط لا تفتح ما أُرسل من أجله».
//
// والحزمةُ تكتب العنوانَ الآن عند كلِّ تنقّل (رقعةٌ فيها)، وهذا الملفُّ
// يقرؤه: عند الإقلاع، وعند كلِّ تبدُّلٍ للـhash (زرُّ الرجوع في المتصفّح،
// ورابطٌ يُلصق). والقراءةُ بـ`SQ_navFn` — دالّةِ التنقّل التي تنشرها الحزمة.
//
// ⚠️ وهو مُضيفٌ لا مُغيّر: إن لم تظهر `SQ_navFn` (حزمةٌ أقدم) لم يحدث شيءٌ
//    ولم ينكسر شيء. ولا يُنادى التنقّلُ إلّا إن اختلفت الوجهةُ عمّا هو
//    معروضٌ فعلًا — وإلّا دارت الحلقةُ: تنقّلٌ يكتب hash يُطلق تنقّلًا.
// ===========================================================================
(function () {
  "use strict";
  var TABS = ["home", "services", "requests", "learn", "notifs", "profile", "tasks"];
  var last = "";

  function current() {
    try {
      var n = JSON.parse(sessionStorage.getItem("sq_nav") || "null");
      return n || null;
    } catch (e) { return null; }
  }

  /** «#/requests/123» → {name:"detail",id:"123"} · «#/profile» → تبويب */
  function parse(hash) {
    var h = String(hash || "").replace(/^#\/?/, "");
    if (!h) return null;
    var p = h.split("/").filter(Boolean);
    if (!p.length) return null;
    if (p[0] === "requests" && p[1]) return { name: "detail", id: p[1] };
    if (p[0] === "tasks" || p[0] === "meetings") {
      return { name: "schedule", t: p[0] === "meetings" ? "meetings" : "mine",
        id: p[1] || "" };
    }
    if (TABS.indexOf(p[0]) >= 0) return { name: "tab", tab: p[0] };
    return null;
  }

  function same(go) {
    var cur = current();
    if (!cur) return false;
    var top = (cur.s || [])[(cur.s || []).length - 1];
    if (go.name === "tab") return cur.t === go.tab && !(cur.s || []).length;
    if (go.name === "detail") return !!top && top.name === "detail"
      && String(top.id) === String(go.id);
    return false;
  }

  function apply(go) {
    if (!go) return;
    if (go.name === "schedule") {
      try {
        if (window.SQ_openSchedule)
          window.SQ_openSchedule(go.t, go.id ? "&task=" + encodeURIComponent(go.id) : "");
      } catch (e) { /* الطبقةُ غيرُ محمَّلةٍ بعد */ }
      return;
    }
    if (same(go)) return;
    try { window.SQ_navFn && window.SQ_navFn(go); } catch (e) { /* لا يُكسر شيء */ }
  }

  // الإقلاع: تُنتظر دالّةُ التنقّل كما ينتظرها فتحُ الإشعار
  function boot() {
    var go = parse(location.hash);
    if (!go) return;
    var tries = 0;
    (function again() {
      if (window.SQ_navFn || window.SQ_openSchedule) { apply(go); return; }
      if (++tries > 40) return;
      setTimeout(again, 250);
    })();
  }

  window.addEventListener("hashchange", function () {
    if (location.hash === last) return;
    last = location.hash;
    apply(parse(location.hash));
  });

  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
