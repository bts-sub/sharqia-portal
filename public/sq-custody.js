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
}());
