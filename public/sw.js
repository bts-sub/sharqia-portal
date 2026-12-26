// ===========================================================================
// sw.js — عامل الخدمة: يجعل البوابة قابلة للتثبيت ويُبقيها تفتح بلا اتصال.
//
// قواعد:
//   1) كتابةُ /api (POST/PATCH/DELETE) لا تُخزَّن أبدًا — تمرّ بمهلةٍ فلا تتعلّق.
//   2) قراءةُ /api (GET) تُخزَّن لتُقرأ بلا اتصال (وصولٌ سريع وعملٌ بلا نت)،
//      لكنها بيانات موظفٍ وجلسة — فتُمسح عند كل تسجيل دخولٍ أو خروج كي لا
//      يقرأ أحدٌ بياناتِ من سبقه على الجهاز نفسه.
//   3) لا شبكةَ بلا مهلة: على اتصالٍ بطيء نلجأ للذاكرة بدل ترك الواجهة معلّقة.
//   4) صفحةُ التطبيق تُعرَض من الذاكرة فورًا وتُحدَّث خلفَها (فتحٌ فوري).
// ===========================================================================
const VERSION = "v98";
const SHELL = `shell-${VERSION}`;
const ASSETS = `assets-${VERSION}`;
// ⚠️ ملفاتٌ لا تتغيّر أبدًا (محرّك العرض والخطوط والأيقونات): ذاكرتها لا
// تحمل رقم الإصدار، فلا تُمحى مع كل نشر. كانت تُمحى وتُنزَّل من جديد —
// ١٫٥ ميجابايت من pdf.js وحده — فيبطئ كل إصدارٍ أجهزةَ الموظفين جميعًا.
const STATIC = "static-v1";
const IMMUTABLE = /^\/(vendor|fonts|icons)\//;
const APIDATA = `apidata-${VERSION}`;      // كاش قراءات GET /api (للعمل بلا اتصال)

// fetch بمهلة: على شبكةٍ بطيئة لا تُترك الواجهة معلّقة إلى الأبد — علاج «بيقف كتير».
function fetchT(req, ms) {
  return new Promise((resolve, reject) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => { ctl.abort(); reject(new Error("timeout")); }, ms);
    fetch(req, { signal: ctl.signal }).then(
      (r) => { clearTimeout(timer); resolve(r); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}
async function clearApiCache() { try { await caches.delete(APIDATA); } catch (e) {} }

// ⚠️ معالجُ التنقّل يَخدم القشرةَ المحفوظةَ ويجلب الطازجةَ خلفَها، فالعاملُ
// يرى النسخةَ الجديدةَ قبلَ الصفحةِ بفتحةٍ كاملة — وكانت الصفحةُ تبقى على
// القديم حتى تُفتح مرّةً أخرى. فيُقرأ رقمُ البناء من القشرة الطازجة ويُبلَّغ
// به كلُّ نافذة؛ وهي تقارنه برقمِها وتتصرّف (public/sq-update.js).
async function announceBuild(res) {
  try {
    const txt = await res.text();
    const m = txt.match(/window\.SQ_BUILD\s*=\s*"([^"]+)"/);
    if (!m) return;
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of wins) c.postMessage({ sq: "new-build", v: m[1] });
  } catch (e) {}
}

// ما يكفي لفتح التطبيق بلا شبكة
const PRECACHE = [
  "/",
  "/manifest.webmanifest",
  "/i18n.js",
  // الشعار: أول ما يراه الموظف في الدخول والرئيسية، فلا يُترك لشبكةٍ قد تتأخّر
  "/logo-mark.png?v=2",
  "/logo-mark-dark.png?v=1",
];

// لا يتغيّر بتغيّر الإصدار، فيُخزَّن مرّةً واحدة ويبقى
const PRECACHE_STATIC = [
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  // محرّك عرض المستندات: تخزينه يجعل الخطاب يُفتح بلا انتظار تنزيله
  "/vendor/pdfjs/pdf.min.js",
  "/vendor/pdfjs/pdf.worker.min.js",
  "/fonts/IBMPlexSansArabic-Regular.ttf",
  "/fonts/IBMPlexSansArabic-SemiBold.ttf",
  "/fonts/Tajawal-Bold.ttf",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    Promise.all([
      caches.open(SHELL).then((c) => c.addAll(PRECACHE)),
      caches.open(STATIC).then(async (c) => {
        // ما هو مخزَّنٌ سلفًا لا يُنزَّل ثانيةً
        const have = await c.keys();
        const has = new Set(have.map((r) => new URL(r.url).pathname));
        const need = PRECACHE_STATIC.filter((p) => !has.has(p));
        if (need.length) await c.addAll(need);
      }),
    ])
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())   // فشل تخزين أصل واحد لا يمنع التثبيت
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const stale = keys.filter((k) =>
      k !== SHELL && k !== ASSETS && k !== STATIC && k !== APIDATA);
    await Promise.all(stale.map((k) => caches.delete(k)));
    await self.clients.claim();

    // ⚠️ أوّلُ تثبيتٍ لا تُعاد فيه النوافذ: لا نسخةَ قديمةً تُستبدَل أصلًا،
    //    والإعادةُ حينها تقع والصفحةُ ما زالت تُركَّب. وقد شُوهد في الفحص:
    //    تنقّلاتٌ متتابعةٌ ثمّ صفحةٌ لا تردّ على شيء.
    const hadOld = stale.some((k) => /^(shell|assets|apidata)-/.test(k));
    if (!hadOld) return;

    // (3) تطبيقٌ مثبّت على iOS لا تنتهي صفحته بإغلاقه — تُستعاد من الذاكرة
    //     بلا إعادة تحميل، فيبقى الموظف على حزمةٍ قديمة إلى الأبد مهما نُشر
    //     جديد. حين يُفعَّل عاملٌ جديد نُعيد تحميل كل نافذة مفتوحة بأنفسنا،
    //     فلا يحتاج أحد إلى إغلاق التطبيق يدويًّا.
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // ⚠️ ولا يُنتظَر النقلُ داخل waitUntil: التنقّلُ يمرّ بمعالج fetch،
    //    ومعالجُ fetch لا يعمل حتى ينتهي التفعيل — فينتظر كلٌّ منهما
    //    صاحبَه. يُطلَق النقلُ ويُترك، وإن أبى فرسالةٌ إلى الصفحة.
    for (const c of wins) {
      try {
        if (typeof c.navigate === "function") {
          c.navigate(c.url).catch(() => { try { c.postMessage("RELOAD"); } catch (e) {} });
        } else c.postMessage("RELOAD");
      } catch { try { c.postMessage("RELOAD"); } catch (e) {} }
    }
  })());
});

// رسالة من الصفحة لتفعيل نسخة جديدة فورًا بعد النشر
self.addEventListener("message", (e) => {
  if (e.data === "SKIP_WAITING") self.skipWaiting();
});

// ───────────────────────────── إشعارات الخلفية ─────────────────────────────
// الإشعار يصل والتطبيق مغلق: هذا هو موضعه الوحيد. والصفحة لا تعمل حينها،
// فلا يُقرأ شيءٌ من حالتها — الحمولة تحمل كل ما يلزم لعرضه وفتحه.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: e.data && e.data.text() }; }
  const title = d.title || "بوابة الموظفين";
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    lang: "ar",
    dir: "rtl",
    tag: d.tag || "sharqia",
    renotify: true,
    // اهتزازٌ قصير: إشعار محضر تحقيق أو موعد استدعاء لا يُترك صامتًا في الجيب
    vibrate: [90, 60, 90],
    data: d.data || {},
    requireInteraction: !!d.requireInteraction,
  }));
});

// الضغط على الإشعار يفتح التطبيق على موضع الخبر لا على صفحته الرئيسية:
// إشعارٌ يقول «استدعاء للتحقيق» ثم يفتح الرئيسية يترك الموظف يبحث عن محضره.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  const q = [];
  if (d.link) q.push("n=" + encodeURIComponent(d.link));
  if (d.penaltyId) q.push("pid=" + encodeURIComponent(d.penaltyId));
  if (d.reqId) q.push("req=" + encodeURIComponent(d.reqId));
  if (d.letterId) q.push("lid=" + encodeURIComponent(d.letterId));
  // ⚠️ «جدولي» تُفتح **داخل** التطبيق لا على صفحةٍ مستقلّة: كان الإشعارُ
  //    يَنقل النافذةَ إلى /schedule فيخرج المُشعَرُ من التطبيق كلِّه —
  //    يختفي شريطُ التبويبات وشريطُ التحيّة، ويبدو كأنّه موقعٌ آخر. فصار
  //    يُفتح جذرُ التطبيق بعلامةٍ يلتقطها schedule-entry.js فيفتح الطبقةَ
  //    فوقه، ونافذةٌ مفتوحةٌ تُبلَّغ رسالةً بلا نقلٍ أصلًا.
  const schedTab = d.link === "task" ? "mine"
    : d.link === "meeting" ? "meetings" : "";
  // ⚠️ ويُحمل رقمُ العنصر لا تبويبُه وحدَه: كان المُشعَرُ يُفتح له
  //    «المهام» فيبحث عمّا أُشعر به بين مهامّه.
  if (schedTab) {
    q.push("sq=schedule", "t=" + schedTab);
    if (d.taskId) q.push("task=" + encodeURIComponent(d.taskId));
    if (d.eventId) q.push("meeting=" + encodeURIComponent(d.eventId));
  }
  const url = "/" + (q.length ? "?" + q.join("&") : "");
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin !== self.location.origin) continue;
      // نافذةٌ مفتوحة: تُركَّز وتُبلَّغ بالوجهة بدل فتح نافذةٍ ثانية للتطبيق نفسه
      await w.focus();
      if (schedTab) {
        w.postMessage({ sq: "schedule-open", t: schedTab,
          taskId: d.taskId || 0, eventId: d.eventId || 0 });
        return;
      }
      w.postMessage({ sq: "notif-open", data: d });
      return;
    }
    await self.clients.openWindow(url);
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;        // لا نتدخّل في نطاق آخر

  // ملفُ تثبيتٍ (APK) يمرّ للشبكة مباشرةً بلا اعتراض: وإلا خدَمه معالجُ التنقّل
  // صفحةَ التطبيق (يخدم "/" لأيّ تنقّل) بدل تنزيل الملف.
  if (url.pathname.endsWith(".apk")) return;

  // صفحة التنزيل الذكية: تمرّ للشبكة بلا اعتراض، وإلا خدَمها معالجُ التنقّل
  // صفحةَ التطبيق (يخدم "/" لأيّ تنقّل) بدل صفحة اختيار النظام.
  if (url.pathname === "/download" || url.pathname === "/app") return;
  if (url.pathname === "/privacy" || url.pathname === "/privacy-policy") return;

  // ⚠️ بوابةُ بيانات الموظفين تمرّ للشبكة بلا اعتراض: معالجُ التنقّل يخدم
  // صفحةَ التطبيق («/») لأيّ تنقّل، فمن فتح التطبيق مرّةً ثمّ ضغط رابط
  // /join رأى التطبيقَ مكان الصفحة — ولا يدري لماذا.
  if (url.pathname === "/join" || url.pathname.startsWith("/join/")
      || url.pathname === "/join.js" || url.pathname === "/join.html") return;

  // ⚠️ وصفحةُ الدعم الفني مثلُها، والعلّةُ فيها أشدّ: يفتحها من تعطّل
  // جهازُه، وأكثرُ من يفتحها موظفٌ التطبيقُ مثبَّتٌ عنده — فلو خدَمه
  // معالجُ التنقّل صفحةَ التطبيق لرأى شاشةَ دخولٍ مكان نموذج البلاغ،
  // وهو لا يبلّغ إلا لأنّ شيئًا تعطّل أصلًا.
  if (url.pathname === "/support" || url.pathname === "/it"
      || url.pathname === "/support.html") return;

  // ⚠️ وصفحةُ «جدولي» مثلُهما: ميزةٌ كاملةٌ خارج حزمة التطبيق (مهامُّ
  // الأقسام واجتماعاتُها)، يصلها الموظفُ ببطاقةٍ في شاشة «حسابي». ولو
  // لم تُستثنَ لخدَمه معالجُ التنقّل صفحةَ التطبيق فرأى الرئيسيّةَ مكانَ
  // جدوله — ولا يدري لماذا. وسكربتُها وقشرتُها معها.
  if (url.pathname === "/schedule" || url.pathname.startsWith("/schedule/")
      || url.pathname === "/schedule.js" || url.pathname === "/schedule.html"
      || url.pathname === "/schedule-entry.js") return;

  // ⚠️ وحاسبةُ نهاية الخدمة مثلُها، وقد وقع بها ما حُذِّر منه هنا بالحرف:
  // أوّلُ فحصٍ في المتصفّح أظهر الطبقةَ وفيها **التطبيقُ نفسُه** مرّةً
  // ثانية — رأسٌ فوق رأسٍ وشريطا تبويباتٍ — لأنّ معالجَ التنقّل خدَم
  // صفحةَ التطبيق مكانَ الحاسبة. والـcurl كان يردّ الحاسبةَ صحيحةً،
  // فالعلّةُ لم تكن في المسار بل في عامل الخدمة وحدَه.
  if (url.pathname === "/eos" || url.pathname === "/eos.js"
      || url.pathname === "/eos.html" || url.pathname === "/eos-entry.js") return;

  // ⚠️ والبطاقةُ المهنيّة مثلُهنّ: رابطٌ عامٌّ يُمسح من QR في مؤتمرٍ أو
  // يُرسَل في محادثة، ويفتحه صاحبُ البطاقة نفسُه ليراه كما يراه الناس —
  // والتطبيقُ مثبَّتٌ عنده، فكان معالجُ التنقّل يخدمه قشرةَ التطبيق
  // فيرى الرئيسيّةَ مكان بطاقته ولا يدري لماذا. والمسارُ في الخادم
  // سليمٌ ومركَّبٌ في موضعه — العلّةُ كانت هنا وحدَها.
  if (url.pathname === "/c" || url.pathname.startsWith("/c/")) return;

  // ─── /api: مهلةٌ فلا تتعلّق، وكاشُ قراءاتٍ للعمل بلا اتصال ───
  if (url.pathname.startsWith("/api/")) {
    // الدخول/الخروج: يمرّ ثم يُمسح كاش القراءات — بيانات جلسةٍ لا تُقرأ لمن بعده.
    if (url.pathname === "/api/login" || url.pathname === "/api/logout") {
      e.respondWith((async () => {
        try { return await fetchT(req, 20000); }
        finally { clearApiCache(); }
      })());
      return;
    }
    // الكتابة (رفع طلب…): مهلةٌ سخيّة كي لا تتعلّق للأبد ثم تفشل بوضوح — بلا
    // كاش ولا إعادةٍ تلقائية (إعادةُ POST بلا مفتاح تكرارٍ تُنشئ طلبين).
    if (req.method !== "GET") {
      e.respondWith(fetchT(req, 30000));
      return;
    }
    if (url.pathname.startsWith("/api/health")) return;   // فحوصٌ لا معنى لتخزينها
    // القراءات: الشبكة أولًا بمهلة، ثم آخر نسخةٍ محفوظة عند الانقطاع أو البطء.
    // ⚠️ وإقلاعُ الشاشة مهلتُه أطول: `/api/home` أحدَ عشرَ قسمًا وخمسون
    //    نداءَ أودو، وقِيس من ١٦ إلى ٣٣ ثانيةً على حِملٍ عالٍ (انظر
    //    lib/homeCache.js). فمهلةُ الثماني ثوانٍ كانت تقطعه وهو ناجح، ثمّ
    //    تردُّ `Response.error()` إن لم يكن محفوظًا — فتُرسَم «لا توجد
    //    طلبات» وعلى الخادم ٧٦. وهي «الثماني ثوانٍ» التي في تقرير الفحص.
    const isBoot = url.pathname === "/api/home";
    e.respondWith((async () => {
      try {
        const fresh = await fetchT(req, isBoot ? 30000 : 8000);
        if (fresh && fresh.status === 200) {
          const c = await caches.open(APIDATA);
          c.put(req, fresh.clone());
        }
        return fresh;
      } catch {
        // ⚠️ والمحفوظُ يُوسَم: كان يُردُّ بحالة 200 كأنّه طازج، فترسم
        //    الواجهةُ بياناتٍ قديمةً ولا أحدَ يعلم. فيُضاف وسمٌ تقرؤه
        //    طبقةُ الصدق (public/sq-truth.js) فتُظهر شريطًا بتاريخه.
        const hit = await caches.match(req, { cacheName: APIDATA });
        if (!hit) return Response.error();
        try {
          const head = new Headers(hit.headers);
          head.set("X-SQ-Stale", hit.headers.get("date") || "1");
          return new Response(await hit.blob(),
            { status: hit.status, statusText: hit.statusText, headers: head });
        } catch { return hit; }
      }
    })());
    return;
  }

  if (req.method !== "GET") return;                       // غير /api وغير GET يمرّ كما هو

  // (2) صفحات التطبيق: النسخة المحفوظة تُعرض فورًا، والشبكة تُحدّثها خلفَها.
  //   كانت الشبكة أولًا، فكل فتحةٍ تنتظر تنزيل الصفحة كاملة (نحو 150 كيلوبايت
  //   مضغوطة) قبل أن يرى الموظف شيئًا. والنسخةُ الجديدة لا تضيع: الصفحة تسأل
  //   الخادم عن رقم النسخة بعد ثوانٍ من فتحها وكل خمس دقائق، فتُحدّث نفسها.
  if (req.mode === "navigate") {
    e.respondWith((async () => {
      const cached = await caches.match("/");
      const net = fetch(req).then(async (fresh) => {
        if (fresh && fresh.ok) {
          const cache = await caches.open(SHELL);
          const forCache = fresh.clone();
          const forBuild = fresh.clone();
          await cache.put("/", forCache);
          announceBuild(forBuild);
        }
        return fresh;
      }).catch(() => null);
      if (cached) { e.waitUntil(net); return cached; }
      return (await net) || Response.error();
    })());
    return;
  }

  // (3) ما لا يتغيّر: من الذاكرة مباشرةً بلا سؤال الشبكة.
  //   محرّك العرض ١٫٥ ميجابايت وخطوطٌ بمئات الكيلوبايت، وكلها ثابتة لا
  //   تتبدّل بإصدار. وكانت تُطلب من الشبكة في كل فتحة، فيقف الموظف ينتظر
  //   تنزيلها قبل أن يظهر الخطاب — وهو ما اشتُكي منه: «الخطاب يطول».
  if (IMMUTABLE.test(url.pathname)) {
    e.respondWith((async () => {
      const hit = await caches.match(req, { cacheName: STATIC });
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.status === 200 && res.type === "basic") {
          const c = await caches.open(STATIC);
          c.put(req, res.clone());
        }
        return res;
      } catch {
        return (await caches.match(req)) || Response.error();
      }
    })());
    return;
  }

  // (4) بقيّة الأصول: الشبكة أولًا، والذاكرة شبكة نجاة عند انقطاعها.
  //   كانت «الذاكرة أولًا مع تحديث في الخلفية»، وهي تُخدّم النسخة السابقة
  //   دائمًا: بعد كل نشر يبقى الموظف على i18n.js القديم حتى الفتحة التالية —
  //   فيرى قاموس ترجمة متأخرًا بإصدار كامل ويظنّ أن الترجمة لم تُصلَح.
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res && res.status === 200 && res.type === "basic") {
        const c = await caches.open(ASSETS);
        c.put(req, res.clone());
      }
      return res;
    } catch {
      return (await caches.match(req)) || Response.error();
    }
  })());
});
