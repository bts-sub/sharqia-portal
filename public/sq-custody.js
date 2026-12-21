/* ===========================================================================
 * sq-custody.js — عهدُ الموظف الحالية في متناول نموذج الطلب.
 *
 * ⚠️ السبب: خدماتُ «إرجاع عهدة» و«بلاغ فقدان» و«صيانة عهدة» و«استبدال»
 *    كانت بلا أيِّ حقلٍ في النموذج (كتلةُ العهد معلّقةٌ على «عهدة جديدة»
 *    وحدَها)، فلا يصل أودو ما العهدةُ المقصودة — وكان يُنشئ عهدةً جديدةً
 *    لكلِّ طلبٍ في الباب. فمن أرجع عهدتَه زادت عهدُه واحدة.
 *
 * ما يفعله: ينادي /api/custody مرّةً عند الإقلاع ويضع العهدَ المستلَمة
 * وحدَها في window.Sq9cust — والنموذجُ يبني منها قائمةَ الاختيار. وما
 * أُرجع أو فُقد لا يُعرض: لا يُرجَع مرّتين ولا يُصان ما ليس في اليد.
 *
 * ⚠️ ولا يُعطّل شيئًا إن تعذّر: القائمةُ تبقى فارغةً والتحقّقُ يمنع الإرسال
 *    برسالةٍ مفهومة، فلا يُرسَل طلبٌ بلا عهدةٍ ولا تُنشأ عهدةٌ بالخطأ.
 * =========================================================================== */
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  if (window.Sq9cust) return;

  var TRIES = [0, 5000, 20000];
  var at = 0;

  function apply(list) {
    if (!Array.isArray(list)) return false;
    // المستلَمةُ وحدَها: الخادمُ يعلّمها open، وإلّا فبالحالة المعروضة
    window.Sq9cust = list.filter(function (c) {
      return c && (c.open === true || c.status === "مُستلَمة");
    }).map(function (c) {
      return { id: c.id, name: c.name || "عهدة", serial: c.serial || "",
        since: c.since || "" };
    });
    return true;
  }

  function pull() {
    fetch("/api/custody", { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!apply(j && j.records) && at < TRIES.length) schedule();
      })
      .catch(function () { if (at < TRIES.length) schedule(); });
  }

  function schedule() {
    var wait = TRIES[at++];
    if (wait === 0) pull();
    else setTimeout(pull, wait);
  }

  schedule();

  // ── الأصولُ الشاغرةُ لعهدةٍ جديدة ──────────────────────────────────
  //
  // ⚠️ قائمةٌ ثانيةٌ ومسارٌ ثانٍ، ولا تُخلَط بالأولى: الأولى عهدُ الموظف
  //    (ما في يده) والثانيةُ أصولُ الشركة الشاغرة (ما يصحُّ أن يُسلَّم).
  //    وخلطُهما يجعله يفتح عهدةً جديدةً على ما هو في عهدته أصلًا.
  //
  // ⚠️ والترشيحُ في أودو لا هنا: الدالّةُ هناك تستبعد خارجَ الخدمة والمفقودَ
  //    وما هو في عهدةٍ مفتوحةٍ لغيره. وأودو يُعيد الفحصَ عند الاعتماد، فلو
  //    شُغل الأصلُ بين فتح النموذج وإرساله امتنع الطلبُ وقيل السبب.
  var aTries = [1500, 8000, 25000];
  var aAt = 0;

  function pullAssets() {
    fetch("/api/custody/assets", { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var rows = j && j.records;
        if (Array.isArray(rows) && rows.length) {
          window.Sq9assets = rows.map(function (a) {
            return {
              id: a.id, name: a.name || "أصل", code: a.code || "",
              location: a.location || "",
            };
          });
          return;
        }
        // فارغةٌ قد تكون حقيقةً (لا أصولَ شاغرة) وقد تكون تعذُّرًا. فتُعاد
        // المحاولةُ مرّاتٍ ثمّ تُترك فارغةً — والنموذجُ يُخفي المنتقيَ حينئذٍ
        // ويمشي بالسلوك القديم، فلا يُحبَس أحدٌ عن طلب عهدة.
        if (!window.Sq9assets) window.Sq9assets = [];
        if (aAt < aTries.length) scheduleAssets();
      })
      .catch(function () {
        if (!window.Sq9assets) window.Sq9assets = [];
        if (aAt < aTries.length) scheduleAssets();
      });
  }

  function scheduleAssets() { setTimeout(pullAssets, aTries[aAt++]); }

  scheduleAssets();
}());
