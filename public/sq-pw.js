/* ===========================================================================
 * sq-pw.js — حاجزُ الكلمة الأوليّة: شاشةٌ تُغطّي التطبيقَ حتى تُغيَّر.
 *
 * ⚠️ السبب: الحساباتُ المفتوحةُ دفعةً كلمتُها الأوليّةُ هي الرقمُ الوظيفيُّ
 *    نفسُه، أي أنّ كلَّ من يعرف رقمَ زميلٍ يدخل بحسابه حتى يُغيّرها ذاك.
 *    فالخادمُ يَردُّ كلَّ مسارٍ بـ403 ما دام الحاجزُ قائمًا — وهذا هو المنعُ
 *    الحقيقيّ. وهذه الشاشةُ وجهُه: بلاها يرى الموظفُ تطبيقًا يَرفض كلَّ شيءٍ
 *    بلا سببٍ مفهوم، فيظنّه معطَّلًا ويتّصل بالموارد البشرية.
 *
 * ⚠️ والواجهةُ حزمةٌ مبنيّةٌ بلا مصدر، فالشاشةُ طبقةٌ فوقها لا شاشةٌ فيها.
 *
 * ⚠️ ولا تظهر لمن لا حاجزَ عليه: تُسأل /api/me مرّةً، و401 (لا جلسة) تعني
 *    شاشةَ الدخول فلا شأنَ لنا بها.
 * =========================================================================== */
(function () {
  "use strict";
  if (typeof window === "undefined" || window.Sq9pw) return;
  window.Sq9pw = { shown: false };

  var BOX = null;

  function el(tag, style, text) {
    var n = document.createElement(tag);
    if (style) n.setAttribute("style", style);
    if (text != null) n.textContent = text;
    return n;
  }

  var FONT = '"Noto Kufi Arabic","Tajawal",system-ui,sans-serif';
  var FIELD = "width:100%;box-sizing:border-box;padding:12px 14px;margin:6px 0 14px;"
    + "border:1px solid #D6DAE3;border-radius:12px;font-size:15px;font-family:" + FONT
    + ";direction:ltr;text-align:left";

  function build() {
    var wrap = el("div",
      "position:fixed;inset:0;z-index:2147483000;background:#F3F5F9;"
      + "display:flex;align-items:center;justify-content:center;padding:18px;"
      + "overflow:auto;font-family:" + FONT + ";direction:rtl");
    var card = el("div",
      "background:#fff;border-radius:18px;box-shadow:0 10px 40px rgba(16,24,40,.14);"
      + "max-width:420px;width:100%;padding:26px 24px");

    card.appendChild(el("div", "font-size:19px;font-weight:700;color:#101828",
      "غيّر كلمة المرور"));
    card.appendChild(el("div",
      "font-size:13.5px;color:#667085;line-height:1.9;margin:10px 0 18px",
      "كلمتك الحالية هي رقمك الوظيفي، ويعرفها غيرك. اخترْ كلمةً جديدةً "
      + "قبل أن تستخدم البوابة — لا تُفتح أي شاشة قبل ذلك."));

    card.appendChild(el("label", "font-size:13px;font-weight:600;color:#344054",
      "كلمة المرور الحالية"));
    var cur = el("input", FIELD);
    cur.type = "password";
    cur.autocomplete = "current-password";
    card.appendChild(cur);

    card.appendChild(el("label", "font-size:13px;font-weight:600;color:#344054",
      "كلمة المرور الجديدة (ثمانية أحرف فأكثر)"));
    var nw = el("input", FIELD);
    nw.type = "password";
    nw.autocomplete = "new-password";
    card.appendChild(nw);

    card.appendChild(el("label", "font-size:13px;font-weight:600;color:#344054",
      "أعد كتابة الجديدة"));
    var again = el("input", FIELD);
    again.type = "password";
    again.autocomplete = "new-password";
    card.appendChild(again);

    var msg = el("div",
      "font-size:13px;color:#D92D20;font-weight:600;line-height:1.8;"
      + "margin:-6px 0 12px;min-height:1px");
    card.appendChild(msg);

    var go = el("button",
      "width:100%;padding:13px;border:0;border-radius:12px;background:#1570EF;"
      + "color:#fff;font-size:15.5px;font-weight:700;cursor:pointer;font-family:" + FONT,
      "حفظ والمتابعة");
    card.appendChild(go);

    var out = el("button",
      "width:100%;padding:11px;margin-top:10px;border:0;border-radius:12px;"
      + "background:transparent;color:#667085;font-size:13.5px;cursor:pointer;"
      + "font-family:" + FONT, "تسجيل الخروج");
    card.appendChild(out);

    out.onclick = function () {
      fetch("/api/logout", { method: "POST", credentials: "same-origin" })
        .then(reload, reload);
    };

    go.onclick = function () {
      msg.textContent = "";
      if (!cur.value || !nw.value) { msg.textContent = "املأ الحقول."; return; }
      if (nw.value.length < 8) {
        msg.textContent = "الجديدة أقصر من ثمانية أحرف."; return;
      }
      if (nw.value !== again.value) {
        msg.textContent = "الجديدة وإعادتها غير متطابقتين."; return;
      }
      go.disabled = true;
      go.textContent = "جارٍ الحفظ…";
      fetch("/api/change-password", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current: cur.value, next: nw.value }),
      })
        .then(function (r) {
          return r.json().catch(function () { return {}; })
            .then(function (j) { return { ok: r.ok, body: j }; });
        })
        .then(function (res) {
          if (res.ok) { reload(); return; }
          go.disabled = false;
          go.textContent = "حفظ والمتابعة";
          msg.textContent = (res.body && res.body.error) || "تعذّر الحفظ.";
        })
        .catch(function () {
          go.disabled = false;
          go.textContent = "حفظ والمتابعة";
          msg.textContent = "تعذّر الاتصال — حاول مرة أخرى.";
        });
    };

    wrap.appendChild(card);
    return wrap;
  }

  function reload() {
    // ⚠️ إعادةُ تحميلٍ كاملةٌ لا إخفاءُ الطبقة: الحزمةُ حمّلت صفحاتِها وهي
    //    تتلقّى 403 من كلّ مسار، فحالتُها الداخليّةُ مليئةٌ بأخطاء. والتحميلُ
    //    من جديدٍ أنظفُ من محاولة إصلاحها من الخارج.
    try { window.location.reload(); } catch (e) { /* لا شيء */ }
  }

  function show() {
    if (window.Sq9pw.shown) return;
    window.Sq9pw.shown = true;
    BOX = build();
    (document.body || document.documentElement).appendChild(BOX);
  }

  function check() {
    fetch("/api/me", { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j && j.user && j.user.mustChangePassword) show();
      })
      .catch(function () { /* لا جلسة أو لا شبكة — لا شأنَ لنا */ });
  }

  // ⚠️ واعتراضُ الردود أيضًا لا سؤالُ /api/me وحدَه: الموارد البشرية قد
  //    تُلزِم موظفًا بالتغيير وهو داخلٌ أصلًا، فيبدأ تطبيقُه يُردُّ من كلِّ
  //    باب. فأوّلُ ردٍّ بالرمز يرفع الشاشةَ بلا انتظار دخولٍ جديد.
  var realFetch = window.fetch ? window.fetch.bind(window) : null;
  if (realFetch) {
    window.fetch = function (input, init) {
      return realFetch(input, init).then(function (res) {
        if (res && res.status === 403) {
          res.clone().json().then(function (j) {
            if (j && j.code === "PASSWORD_CHANGE_REQUIRED") show();
          }).catch(function () { /* ردٌّ غيرُ JSON */ });
        }
        return res;
      });
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", check);
  } else {
    check();
  }
}());
