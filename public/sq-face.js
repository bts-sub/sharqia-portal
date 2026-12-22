/* ===========================================================================
 * sq-face.js — الحضورُ الذكيُّ بالتعرّف على الوجه.
 *
 * ⚠️ لماذا سكربتٌ محقونٌ لا تعديلٌ في الحزمة: حزمةُ الواجهة مبنيّةٌ بلا
 *    مصدر، وشاشةُ البصمة فيها. فيُعترَض نداءُ /api/attendance/punch نفسُه:
 *    قبل أن يمضي، يُجرى تحدّي الحيوية وتُستخرج بصمةُ الوجه وتُضاف إلى
 *    الحمولة. فلا يتغيّر في الحزمة حرفٌ واحد، ولا تنكسر شاشةٌ إن عُطِّل
 *    هذا الملفّ.
 *
 * ⚠️ والحكمُ ليس هنا: هذا الملفّ يصوّر ويستخرج المتّجه — والمقارنةُ في
 *    أودو. ولو حكم الجهازُ لأرسل «تطابق: نعم» بنداءٍ مباشرٍ بلا كاميرا.
 *
 * ⚠️ والجهازُ القديم لا يُمنع من البصم: إن لم تُحمَّل المكتبةُ أو لم تُفتح
 *    الكاميرا، تمضي البصمةُ موسومةً «بدون تحقّق وجه» — وهذا سلوكٌ مقصود،
 *    لا عطلٌ يُسكَت عنه: الموظفُ واقفٌ في بابه ولا يُترك بلا بصمة.
 *
 * ⚠️ والمكتبةُ محلّيةٌ لا من شبكةٍ خارجية: تُقرأ من /vendor/human/human.js
 *    (انظر public/vendor/human/README.md). فلا يُرسَل وجهُ موظفٍ إلى خدمةٍ
 *    خارج خادمنا، ولا يتوقّف الحضورُ على بقاء موقعٍ غيرِنا.
 * =========================================================================== */
(function () {
  "use strict";
  if (typeof window === "undefined" || !window.fetch) return;

  var PUNCH = /\/api\/attendance\/punch(\?|$)/;
  var LIB = "/vendor/human/human.js";
  var MODELS = "/vendor/human/models/";

  var status = null;      // ما يردّه /api/face/status
  var human = null;       // نسخةُ المكتبة بعد تحميلها
  var libTried = false;

  function log() {
    try { console.log.apply(console, ["👤 وجه:"].concat([].slice.call(arguments))); }
    catch (e) { /* لا شيء */ }
  }

  // ---------------------------------------------------------------- الحالة
  function loadStatus() {
    return fetch("/api/face/status", { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { status = j || {}; window.Sq9face = status; return status; })
      .catch(function () { status = {}; return status; });
  }

  // ---------------------------------------------------------- تحميلُ المكتبة
  function loadLib() {
    if (human) return Promise.resolve(human);
    if (libTried) return Promise.resolve(null);
    libTried = true;
    return new Promise(function (resolve) {
      var s = document.createElement("script");
      s.src = LIB;
      s.async = true;
      s.onload = function () {
        try {
          var H = window.Human && (window.Human.Human || window.Human);
          if (!H) { log("المكتبة حُمّلت ولا كائنَ Human فيها"); return resolve(null); }
          human = new H({
            modelBasePath: MODELS,
            backend: "wasm",
            wasmPath: MODELS,
            face: {
              enabled: true,
              detector: { rotation: false, maxDetected: 1, return: false },
              mesh: { enabled: true },
              iris: { enabled: true },         // الرمشةُ تُقاس من العين
              description: { enabled: true },  // ومنه يخرج المتّجه
              emotion: { enabled: false },
              antispoof: { enabled: true },
              liveness: { enabled: true },
            },
            body: { enabled: false }, hand: { enabled: false },
            object: { enabled: false }, gesture: { enabled: true },
            filter: { enabled: true, equalization: true },
          });
          human.load().then(function () { resolve(human); })
            .catch(function (e) { log("تعذّر تحميلُ النماذج:", e.message); resolve(null); });
        } catch (e) { log("تعذّرت تهيئةُ المكتبة:", e.message); resolve(null); }
      };
      s.onerror = function () {
        log("المكتبةُ غيرُ موجودةٍ في " + LIB + " — البصمةُ بالنطاق وحدَه");
        resolve(null);
      };
      document.head.appendChild(s);
    });
  }

  // ------------------------------------------------------------- الكاميرا
  function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
      return Promise.reject(new Error("لا كاميرا في هذا الجهاز"));
    return navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    }).then(function (stream) {
      var v = document.createElement("video");
      v.autoplay = true; v.muted = true; v.playsInline = true;
      v.srcObject = stream;
      return v.play().then(function () { return { video: v, stream: stream }; });
    });
  }

  function closeCamera(cam) {
    try { (cam.stream.getTracks() || []).forEach(function (t) { t.stop(); }); }
    catch (e) { /* لا شيء */ }
  }

  function snapshot(video) {
    try {
      var c = document.createElement("canvas");
      c.width = video.videoWidth || 640; c.height = video.videoHeight || 480;
      c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.6).split(",")[1] || "";
    } catch (e) { return ""; }
  }

  // ------------------------------------------------------- تحدّي الحيوية
  //
  // ⚠️ التحدّي من الخادم لا من هنا: نطلبه، ثمّ نُثبت إتمامه، ثمّ نردّه معه.
  //    ولو صُنع هنا لصُنع بيدٍ أيضًا.
  function getChallenge() {
    return fetch("/api/face/challenge", {
      method: "POST", credentials: "same-origin", cache: "no-store",
    }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }

  /** يراقب الوجهَ حتى يُتمّ المطلوب، أو تنتهي المهلة. */
  function runChallenge(cam, kind, onHint) {
    var DEADLINE = Date.now() + 15000;
    var baseYaw = null;
    var sawClosed = false;
    return new Promise(function (resolve) {
      (function tick() {
        if (Date.now() > DEADLINE) return resolve({ ok: false, reason: "انتهت مهلة التحدّي" });
        human.detect(cam.video).then(function (res) {
          var f = res && res.face && res.face[0];
          if (!f) { onHint("قرّب وجهك إلى الكاميرا"); return setTimeout(tick, 220); }
          // ⚠️ مضادُّ الانتحال أوّلًا: صورةٌ مطبوعةٌ أمام الكاميرا تُكشف هنا،
          //    وبلا هذا الفحص يمرّ من يرفع صورةَ زميله.
          if (typeof f.real === "number" && f.real < 0.5)
            return resolve({ ok: false, reason: "الصورةُ ليست لوجهٍ حيّ" });
          if (kind === "blink") {
            var open = (f.mesh && f.mesh.length) ? eyeOpen(f) : null;
            if (open === null) { onHint("انظر إلى الكاميرا مباشرة"); return setTimeout(tick, 220); }
            if (open < 0.18) sawClosed = true;
            else if (sawClosed && open > 0.26) return resolve({ ok: true, face: f });
            onHint(sawClosed ? "افتح عينيك" : "ارمش مرّةً واحدة");
          } else {
            var yaw = (f.rotation && f.rotation.angle && f.rotation.angle.yaw) || 0;
            if (baseYaw === null) baseYaw = yaw;
            if (Math.abs(yaw - baseYaw) > 0.35) return resolve({ ok: true, face: f });
            onHint("أدِر رأسك قليلًا يمينًا أو يسارًا");
          }
          setTimeout(tick, 220);
        }).catch(function (e) { resolve({ ok: false, reason: e.message }); });
      }());
    });
  }

  /** انفتاحُ العين: نسبةُ ارتفاع الجفن إلى عرض العين — تقريبٌ يكفي للرمشة. */
  function eyeOpen(f) {
    try {
      var m = f.mesh;
      var top = m[159], bot = m[145], l = m[33], r = m[133];
      if (!top || !bot || !l || !r) return null;
      var h = Math.abs(top[1] - bot[1]);
      var w = Math.abs(l[0] - r[0]) || 1;
      return h / w;
    } catch (e) { return null; }
  }

  // --------------------------------------------------------- جمعُ المتّجه
  function vectorOf(face) {
    var v = face && (face.embedding || face.descriptor);
    return (Array.isArray(v) && v.length >= 64) ? v : null;
  }

  var hintBox = null;
  function hint(text) {
    if (!text) { if (hintBox) { hintBox.remove(); hintBox = null; } return; }
    if (!hintBox) {
      hintBox = document.createElement("div");
      hintBox.setAttribute("dir", "rtl");
      hintBox.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:2147483646;"
        + "background:#0f172a;color:#fff;padding:14px 16px;text-align:center;"
        + "font-size:15px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;"
        + "box-shadow:0 -6px 24px rgba(0,0,0,.35)";
      document.body.appendChild(hintBox);
    }
    hintBox.textContent = text;
  }

  /**
   * يُجري الدورةَ كاملة ويردّ ما يُضاف إلى حمولة البصمة.
   * لا يرمي أبدًا: ما تعذّر يمضي موسومًا.
   */
  function faceFields() {
    if (!status || !status.eligible) return Promise.resolve({});
    if (!status.consent || !status.enrolled) {
      return Promise.resolve({ faceUnavailable: true,
        faceReason: status.consent ? "لم يُسجَّل وجهُه بعد" : "بلا موافقة" });
    }
    return loadLib().then(function (h) {
      if (!h) return { faceUnavailable: true, faceReason: "المكتبة غير متاحة على الجهاز" };
      return getChallenge().then(function (ch) {
        if (!ch || !ch.token)
          return { faceUnavailable: true, faceReason: "تعذّر إصدارُ تحدّي الحيوية" };
        return openCamera().then(function (cam) {
          hint(ch.kind === "blink" ? "ارمش مرّةً واحدة" : "أدِر رأسك قليلًا");
          return runChallenge(cam, ch.kind, hint).then(function (r) {
            var photo = snapshot(cam.video);
            closeCamera(cam);
            hint("");
            if (!r.ok) {
              // ⚠️ فشلُ التحدّي لا يمنع البصمة: تمضي بلا متّجهٍ فتُوسَم
              //    «بدون تحقّق وجه»، ويُراجعها بشرٌ إن لزم.
              log("لم يكتمل التحدّي:", r.reason);
              return { faceUnavailable: true,
                faceReason: String(r.reason || "لم يكتمل تحدّي الحيوية") };
            }
            var vec = vectorOf(r.face);
            if (!vec) return { faceUnavailable: true, faceReason: "تعذّر استخراجُ بصمة الوجه" };
            return { faceEmbedding: vec, faceChallenge: ch.token, facePhoto: photo };
          });
        }).catch(function (e) {
          hint("");
          return { faceUnavailable: true, faceReason: String(e.message || "تعذّرت الكاميرا") };
        });
      });
    }).catch(function (e) {
      return { faceUnavailable: true, faceReason: String(e.message || "تعذّر التحقّق") };
    });
  }

  // ------------------------------------------------- اعتراضُ نداء البصمة
  var nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = (typeof input === "string") ? input
      : (input && input.url) || "";
    var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (method !== "POST" || !PUNCH.test(url) || !init || typeof init.body !== "string")
      return nativeFetch(input, init);

    var body;
    try { body = JSON.parse(init.body); } catch (e) { return nativeFetch(input, init); }
    // بصمةٌ مرّت من هنا مرّةً لا تُعاد
    if (body && (body.faceEmbedding || body.faceUnavailable))
      return nativeFetch(input, init);

    var ready = status ? Promise.resolve(status) : loadStatus();
    return ready.then(faceFields).then(function (extra) {
      if (!extra || !Object.keys(extra).length) return nativeFetch(input, init);
      var next = Object.assign({}, init, {
        body: JSON.stringify(Object.assign({}, body, extra)),
      });
      return nativeFetch(input, next);
    }).catch(function () { return nativeFetch(input, init); });
  };

  // ------------------------------------------------- الدعوةُ إلى التسجيل
  //
  // ⚠️ شريطٌ صغيرٌ فوق لا شاشةٌ تحجب: من لم يُسجَّل وجهُه بعدُ يبصم اليوم
  //    كما كان، وإنّما يُدعى. والشاشةُ الحاجبةُ تُغلَق بلا قراءة.
  //
  // ⚠️ ويُعرض مرّةً في اليوم: دعوةٌ تتكرّر مع كلِّ فتحةٍ تصير إزعاجًا
  //    يُغلَق بلا نظر، فتضيع الدعوةُ ويضيع معها الغرض.
  var BAR_KEY = "sq9faceBar";
  function askedToday() {
    try { return localStorage.getItem(BAR_KEY) === new Date().toISOString().slice(0, 10); }
    catch (e) { return false; }
  }
  function markAsked() {
    try { localStorage.setItem(BAR_KEY, new Date().toISOString().slice(0, 10)); }
    catch (e) { /* لا شيء */ }
  }

  function inviteBar() {
    if (askedToday()) return;
    if (location.pathname === "/face") return;
    var bar = document.createElement("div");
    bar.setAttribute("dir", "rtl");
    bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:2147483645;"
      + "background:#17191E;color:#ECEDEF;padding:10px 12px;display:flex;gap:10px;"
      + "align-items:center;font-size:13.5px;"
      + "font-family:system-ui,-apple-system,'Segoe UI',sans-serif;"
      + "box-shadow:0 4px 18px rgba(0,0,0,.3)";
    var txt = document.createElement("span");
    txt.style.cssText = "flex:1;line-height:1.6";
    txt.textContent = "سجّل وجهك مرّةً واحدةً ليُثبَّت حضورُك باسمك.";
    var go = document.createElement("button");
    go.textContent = "سجّل الآن";
    go.style.cssText = "border:none;border-radius:9px;padding:8px 14px;cursor:pointer;"
      + "background:#C9A227;color:#1B1B1B;font-weight:700;font-family:inherit;font-size:13.5px";
    go.onclick = function () { markAsked(); location.href = "/face"; };
    var later = document.createElement("button");
    later.textContent = "لاحقًا";
    later.style.cssText = "border:1px solid #2B2F37;border-radius:9px;padding:8px 12px;"
      + "cursor:pointer;background:transparent;color:#B3B8C2;font-family:inherit;font-size:13.5px";
    later.onclick = function () { markAsked(); bar.remove(); };
    bar.appendChild(txt); bar.appendChild(go); bar.appendChild(later);
    document.body.appendChild(bar);
  }

  // تُقرأ الحالةُ مرّةً عند الإقلاع فلا تنتظرها أوّلُ بصمة
  loadStatus().then(function (s) {
    if (!s || !s.eligible) return;
    log("مفعَّلٌ لهذا الحساب · مسجَّل: " + (s.enrolled ? "نعم" : "لا"));
    if (!s.consent || !s.enrolled) {
      if (document.body) inviteBar();
      else document.addEventListener("DOMContentLoaded", inviteBar);
    }
  });
}());
