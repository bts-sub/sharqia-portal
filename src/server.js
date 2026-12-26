// ===========================================================================
// server.js — نقطة تشغيل الخادم
//   Helmet + compression + cookie-parser + CORS (اختياري) + المسارات + تقديم الواجهة
// ===========================================================================
import express from "express";
import helmet from "helmet";
import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

import { config, warnConfig } from "./config.js";
import { seedAdminIfEmpty } from "./lib/users.js";
import { isTestMode } from "./lib/settings.js";
import { testConnection, urgentLane } from "./lib/odooClient.js";
import { maskCreds } from "./lib/odooCreds.js";
import { AppError } from "./lib/errors.js";

import authRoutes from "./routes/auth.js";
import odooRoutes from "./routes/odoo.js";
import employeeRoutes from "./routes/employee.js";
import leaveRoutes from "./routes/leaves.js";
import requestRoutes from "./routes/requests.js";
import attachmentRoutes from "./routes/attachments.js";
import attendanceRoutes from "./routes/attendance.js";
import notificationRoutes from "./routes/notifications.js";
import settingsRoutes from "./routes/settings.js";
import permissionRoutes from "./routes/permissions.js";
import userRoutes from "./routes/users.js";
import letterRoutes from "./routes/letters.js";
import integrationRoutes from "./routes/integration.js";
import learningRoutes from "./routes/learning.js";
import disciplineRoutes from "./routes/discipline.js";
import pushRoutes from "./routes/push.js";
import cardRoutes from "./routes/card.js";
import downloadRoutes from "./routes/download.js";
import legalRoutes from "./routes/legal.js";
import certRoutes from "./routes/certs.js";
import iclockRoutes from "./routes/iclock.js";
import joinRoutes from "./routes/join.js";
import supportRoutes from "./routes/support.js";
import salesRoutes from "./routes/sales.js";
import warehouseRoutes from "./routes/warehouse.js";
import scheduleRoutes from "./routes/schedule.js";
import homeRoutes from "./routes/home.js";
import { requireAuth } from "./middleware/auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

// خلف Nginx: ثِق بالـ proxy الأول للحصول على IP الحقيقي (لتحديد المعدل)
app.set("trust proxy", 1);

// أمان ورؤوس. نسمح بالسكربتات المضمّنة لأن الواجهة ملف HTML واحد يحوي React مضمّنًا.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      // static.cloudflareinsights.com: كلاودفلير تحقن سكربتَ القياس في صفحةِ
      // أيِّ نطاقٍ يمرّ بها إن كانت Web Analytics مفعَّلة — ليس من حزمتنا ولا
      // نملك إسقاطه من المصدر، فكان يُحجب ويُسجَّل خطأً في كلِّ فتحة. وأضيقُ
      // منه: إطفاءُ Web Analytics من لوحة كلاودفلير، فلا يُحقَن أصلًا.
      "script-src": ["'self'", "'unsafe-inline'", "'unsafe-eval'", "blob:",
        "https://static.cloudflareinsights.com"],
      "script-src-elem": ["'self'", "'unsafe-inline'", "blob:",
        "https://static.cloudflareinsights.com"],
      "worker-src": ["'self'", "blob:"],
      "connect-src": ["'self'", "https://static.cloudflareinsights.com"],
      "img-src": ["'self'", "data:", "https:"],
      "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      "style-src-elem": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      "font-src": ["'self'", "data:", "https://fonts.gstatic.com", "https:"],
      // مشغّلات الفيديو التدريبي داخل الشاشة. بدون frame-src صريح يرث
      // default-src 'self' فيُحجب كل إطار خارجي — والدرس يبقى بلا فيديو.
      // والقائمة محصورة في مشغّلَين معروفَين لا "https:" مفتوحة: الإطار
      // يُنفّذ سكربتات، فتوسيعه يوسّع سطح الهجوم بلا داعٍ.
      "frame-src": ["'self'", "https://www.youtube.com",
        "https://www.youtube-nocookie.com", "https://player.vimeo.com"],
      // ملفات الفيديو المرفوعة على أي مستضيف تُشغَّل بوسم video لا بإطار،
      // فلا تُنفِّذ شيئًا — ويكفيها https.
      "media-src": ["'self'", "data:", "blob:", "https:"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(compression());

// ⚠️ Permissions-Policy: ما لا يستعمله التطبيقُ يُغلَق صراحةً، فلا يفتحه
// سكربتٌ حُقن يومًا ولا إطارٌ مضمَّن. والتطبيقُ يستعمل اثنين لا غير —
// الكاميرا (صورةُ الملفّ ومسحُ الباركود) والموقع (بصمةُ الحضور) — وكلاهما
// من المصدر نفسِه. وما عداهما مغلقٌ على الجميع.
// ⚠️ والقائمةُ مقصورةٌ على ما تعرفه المتصفّحاتُ فعلًا: اسمٌ مجهولٌ يُسجَّل
// تحذيرًا في الطرفيّة عند كلِّ فتحة، وقد شكا تقريرُ الفحص من ضجيجها.
app.use((req, res, next) => {
  res.setHeader("Permissions-Policy", [
    "camera=(self)", "geolocation=(self)", "microphone=()", "payment=()",
    "usb=()", "autoplay=()", "display-capture=()", "midi=()", "serial=()",
    "bluetooth=()", "accelerometer=()", "gyroscope=()", "magnetometer=()",
  ].join(", "));
  next();
});
app.use(express.json({ limit: "30mb" }));   // يسمح بالمرفقات base64 — أوسع من سقف المرفقات نفسه (٢٤م) فلا يُردّ ملفٌّ كامل بخطأٍ غامض
app.use(cookieParser());

// الكتابة قبل القراءة عند أودو (odooClient): ما يجري في طلبٍ غير GET يخرج لأودو قبل القراءات المنتظرة، فلا يقف
// «حفظ العميل» و«إرسال للكاشير» خلف تحديث القوائم من كل الجوالات. بعد قراءة الجسم (express.json) لا قبلها: سياقٌ
// يبدأ قبلها يضيع في أحداث قراءة الطلب.
app.use((req, res, next) => (req.method === "GET" || req.method === "HEAD" ? next() : urgentLane(next)));

// سجل وصول مختصر: سطر واحد لكل طلب. بدونه لا يوجد أي أثر حين يقول موظف
// «طلبي لم يصل». لا تُسجَّل أجسام الطلبات إطلاقًا (فيها base64 وكلمات مرور).
app.use((req, res, next) => {
  if (req.path === "/api/health") return next();
  const t0 = Date.now();
  res.on("finish", () => {
    if (!req.path.startsWith("/api/")) return;   // الملفات الساكنة لا تُسجَّل
    const line = {
      t: new Date().toISOString(), m: req.method, p: req.path,
      s: res.statusCode, ms: Date.now() - t0,
      u: req.user?.login || "-", ip: req.ip,
    };
    if (res.statusCode >= 400) console.warn("⚠️", JSON.stringify(line));
    else console.log(JSON.stringify(line));
  });
  next();
});
if (config.corsOrigin) app.use(cors({ origin: config.corsOrigin, credentials: true }));

// فحص صحّة
app.get("/api/health", (req, res) =>
  res.json({ ok: true, version: config.version, env: config.env, testMode: isTestMode() }));

// سجلّ أخطاء العميل — لتشخيص الشاشة البيضاء على أجهزة الموظفين (WebView).
// بلا مصادقة كي يعمل قبل الدخول؛ لا يُخزَّن شيءٌ حسّاس (رسالة الخطأ والـUA فقط).
app.post("/api/clientlog", (req, res) => {
  try {
    const b = req.body || {};
    console.warn("🖥️ CLIENTERR " + JSON.stringify({
      msg: String(b.msg || "").slice(0, 300), src: String(b.src || "").slice(0, 200),
      ln: b.ln, cl: b.cl, stack: String(b.stack || "").slice(0, 700),
      ver: b.ver, ua: String(b.ua || "").slice(0, 220), url: String(b.url || "").slice(0, 200),
    }));
  } catch { /* لا نُفشل أبدًا */ }
  res.status(204).end();
});

// تشخيص الاتصال بأودو.
//   عام: حالة فقط — تكفي لمراقبة التشغيل (UptimeRobot) ولا تكشف شيئًا.
//   بالتفاصيل: للأدمن فقط عبر ?key=<INTEGRATION_TOKEN> — الرابط واسم قاعدة
//   البيانات واسم حساب الخدمة ثلاثة أرباع بيانات الدخول إلى Odoo، ونشرها
//   للعامة يحوّل أي كلمة مرور ضعيفة إلى اختراق كامل.
app.get("/api/health/odoo", async (req, res) => {
  const detailed = !!config.integrationToken && req.query.key === config.integrationToken;
  const detail = detailed ? { odoo: maskCreds() } : {};
  if (isTestMode()) {
    return res.json({ ok: false, testMode: true, reason: "وضع الاختبار مفعّل — لا يتم الاتصال بأودو", ...detail });
  }
  try {
    const r = await testConnection();
    // ⚠️ انحرافُ مسار الاعتماد يُعرض هنا: المسارُ موصوفٌ في أودو وفي نسخة
    //    طوارئ على الخادم وفي حزمة الواجهة، وقد اختلفت فعلًا في مرحلة «مدير
    //    الموارد البشرية». فمقارنتُها تُقرأ من هذا المسار بلا دخولٍ ولا بحث.
    const { flowDrift } = await import("./odooActions.js");
    res.json({ ok: true, testMode: false, odooVersion: r.odooVersion,
      approvalFlow: flowDrift(), ...detail });
  } catch (e) {
    res.status(503).json({ ok: false, testMode: false, ...(detailed ? { error: e.message } : {}), ...detail });
  }
});

// المسارات
// ⚠️ ملفّ الموظف الذاتي قبل كل راوترٍ يحرس ما يمرّ به: راوتراتٌ كثيرة
// تبدأ بـ router.use(requireAuth)، وهي تحرس كل نداءٍ يمرّ بها لا ما
// تُطابقه وحده. فبابٌ مفتوحٌ بعدها لا يُفتح أبدًا — يُردّ بـ«الجلسة غير
// صالحة» قبل أن يبلغه النداء.
  // ⚠️ نطاقٌ مستقلٌّ لبوابة البيانات: التطبيقُ مثبَّتٌ على hr، وعاملُ خدمته
  // يلتقط تنقّلات نطاقه، وأندرويد يفتح المثبَّتَ لروابطه. فما دامت البوابةُ
  // على نطاقه بقيت تُخطَف إليه. وعلى data لا تطبيقَ أصلًا: لا عامل خدمة،
  // ولا مانيفست، ولا صفحةَ دخول — صفحةُ بياناتٍ وحدها.
  const DATA_HOST = (process.env.DATA_HOST || "data.sharqiaa-tech.net").toLowerCase();
  const onDataHost = (req) =>
    String(req.hostname || "").toLowerCase() === DATA_HOST;

  app.use((req, res, next) => {
    if (!onDataHost(req)) return next();
    const p = req.path;
    // عاملُ الخدمة والمانيفست يُردّان بلا وجود: تحويلُهما إلى الصفحة يُوهم
    // المتصفّح بوجودهما، والغرضُ ألّا يقوم على هذا النطاق تطبيقٌ أصلًا.
    if (p === "/sw.js" || p === "/manifest.webmanifest") return res.status(404).end();
    // ما يلزم الصفحةَ وحده: هي وسكربتها وشعارُها ونداءاتُها
    const allowed =
      p === "/" || p === "/join" || p.startsWith("/join/") ||
      p === "/join.js" || p === "/join.html" ||
      p === "/api/join/options" || p.startsWith("/api/join/") ||
      p === "/logo-mark.png" || p === "/logo-head.png" || p === "/office-bg.jpg" ||
      p.startsWith("/fonts/") ||
      p === "/favicon.ico" || p === "/robots.txt";
    if (!allowed) {
      // لا تطبيقَ هنا: من طلب مسارًا آخر يُردّ إلى الصفحة لا إلى التطبيق
      if (p.startsWith("/api/")) return res.status(404).json({ error: "غير متاح على هذا النطاق" });
      return res.redirect(302, "/");
    }
    return next();
  });

  // ⚠️ ونطاقٌ ثالثٌ للدعم الفني، للعلّة نفسها وأشدّ: أندرويد يفتح التطبيقَ
  // المثبَّتَ لروابط نطاقه قبل أن تبلغ المتصفّحَ أصلًا، واستثناءُ عامل
  // الخدمة لا يبلغ ذلك. ومن يفتح صفحةَ الدعم قد تعطّل عنده شيءٌ فعلًا —
  // فلا يُقابَل بشاشة دخولٍ لا يريدها.
  //
  // وهو نطاقٌ مستقلٌّ عن نطاق البيانات أيضًا: بابُ بلاغِ عطلٍ غيرُ باب
  // تعبئةِ ملفّ موظف، ومن يُعطى أحدهما لا يُفتح له الآخر.
  const IT_HOST = (process.env.IT_HOST || "it.sharqiaa-tech.net").toLowerCase();
  const onItHost = (req) =>
    String(req.hostname || "").toLowerCase() === IT_HOST;

  app.use((req, res, next) => {
    if (!onItHost(req)) return next();
    const p = req.path;
    if (p === "/sw.js" || p === "/manifest.webmanifest") return res.status(404).end();
    const allowed =
      p === "/" || p === "/support" || p === "/it" || p === "/support.html" ||
      p === "/api/support" || p === "/api/support/options" ||
      p === "/api/support/status" || p === "/api/support/contact" ||
      p === "/support-bg.jpg" ||
      p === "/logo-mark.png" || p === "/logo-head.png" || p === "/office-bg.jpg" ||
      p.startsWith("/fonts/") ||
      p === "/favicon.ico" || p === "/robots.txt";
    if (!allowed) {
      if (p.startsWith("/api/")) return res.status(404).json({ error: "غير متاح على هذا النطاق" });
      return res.redirect(302, "/");
    }
    return next();
  });

  // ⚠️ ونطاقٌ رابعٌ لتطبيق المبيعات pos: لا يصله إلا واجهة المبيعات /api/sales/*
  // (الواجهة نفسها تُخدَم من حاوية nginx مستقلّة؛ هنا الـAPI فقط). فبابُ
  // المبيعات معزولٌ عن بوابة الموظفين: من فُتح له لا يبلغ auth ولا HR.
  const POS_HOST = (process.env.POS_HOST || "pos.sharqiaa-tech.net").toLowerCase();
  const onPosHost = (req) => String(req.hostname || "").toLowerCase() === POS_HOST;
  app.use((req, res, next) => {
    if (!onPosHost(req)) return next();
    const p = req.path;
    if (p === "/api/health" || p.startsWith("/api/sales/")) return next();
    if (p.startsWith("/api/")) return res.status(404).json({ error: "غير متاح على هذا النطاق" });
    return res.status(404).end();
  });

  // ⚠️ ونطاقٌ خامسٌ لتطبيق المخازن warehouse: لا يصله إلا واجهة المخازن /api/wh/*
  // (الواجهة من حاوية nginx مستقلّة؛ هنا الـAPI فقط). معزولٌ عن البوابة وعن المبيعات.
  const WH_HOST = (process.env.WH_HOST || "warehouse.sharqiaa-tech.net").toLowerCase();
  const onWhHost = (req) => String(req.hostname || "").toLowerCase() === WH_HOST;
  app.use((req, res, next) => {
    if (!onWhHost(req)) return next();
    const p = req.path;
    if (p === "/api/health" || p.startsWith("/api/wh/")) return next();
    if (p.startsWith("/api/")) return res.status(404).json({ error: "غير متاح على هذا النطاق" });
    return res.status(404).end();
  });

// واجهة المبيعات مع Odoo (/api/sales/*) — عامّة (محميّة بمفتاح X-Sales-Key + host-gate
// لنطاق pos)، فتُركَّب قبل الراوترات المحميّة بتسجيل الدخول حتى لا تحجبها requireAuth.
app.use(salesRoutes);
app.use(warehouseRoutes);
app.use("/api", joinRoutes);
app.use("/api", supportRoutes);
app.use("/api", integrationRoutes);
app.use("/api", authRoutes);
app.use("/api", odooRoutes);
app.use("/api", employeeRoutes);
app.use("/api", leaveRoutes);
app.use("/api", requestRoutes);
app.use("/api", attachmentRoutes);
app.use("/api", attendanceRoutes);
app.use("/api", notificationRoutes);
app.use("/api", settingsRoutes);
app.use("/api", permissionRoutes);
app.use("/api", userRoutes);
app.use("/api", letterRoutes);
app.use("/api", learningRoutes);
app.use("/api", disciplineRoutes);
app.use("/api", pushRoutes);
app.use("/api", scheduleRoutes);
// إقلاعُ الشاشة في نداءٍ واحد
app.use("/api", homeRoutes);
app.use(certRoutes);
// البطاقة المهنية: يحمل مساري /api/me/card و /c/:token — يُركّب قبل التقاط
// الواجهة لكل المسارات (app.get("*")) وإلا ابتلعت الصفحةُ العامةَ الرابطَ.
app.use(cardRoutes);
// صفحة التنزيل الذكية (/download و /app) — قبل التقاط الواجهة لكل المسارات.
app.use(downloadRoutes);
// صفحة سياسة الخصوصية (/privacy) — مطلوبة لنشر المتاجر، قبل التقاط الواجهة.
app.use(legalRoutes);
// مستقبِل ADMS/Push لأجهزة البصمة ZKTeco (/iclock/*) — قبل التقاط الواجهة.
app.use(iclockRoutes);

// تقديم الواجهة (ملف HTML الواحد) — إن وُجد
const frontendPath = path.resolve(__dirname, "..", config.frontendFile);
if (fs.existsSync(frontendPath)) {
  const publicDir = path.dirname(frontendPath);

  // ⚠️ رقمُ النسخة يُحقَن عند الإقلاع، ولا يُكتب بيد أحد في الحزمة ولا في
  // عامل الخدمة. كان مكتوبًا في ثلاثة مواضع تُحدَّث يدويًّا، فتفترق: الخادم
  // يقول 1.85 والحزمة تقول 1.94 وعاملُ الخدمة يقول v96. والتطبيق يعرف أنه
  // قديمٌ بمقارنة رقمه برقم الخادم — فما داما لا يتطابقان أبدًا فالمقارنة
  // لا تدلّ على شيء، ويبقى الموظف على نسخةٍ قديمة حتى يطلب التحديث بيده.
  //
  // فصار المصدر واحدًا: package.json. رفعُه وحده ينشر التحديث على الأجهزة
  // كلّها: يتغيّر رقم الحزمة فتُعيد الصفحة تحميل نفسها، ويتغيّر اسم مخزن
  // عامل الخدمة فيُستبدل العامل ويُفرَّغ القديم.
  const stamp = (src) => src
    .replace(/window\.SQ_BUILD\s*=\s*"[^"]*"/, `window.SQ_BUILD = "${config.version}"`)
    .replace(/const VERSION = "[^"]*"/, `const VERSION = "v${config.version}"`);

  // ⚠️ مدخلُ «جدولي» يُحقَن عند الإقلاع ولا يُكتب في الحزمة: الحزمةُ
  // مبنيّةٌ لا مصدرَ لها، وما يُكتب فيها يضيع يومَ تُعاد بناؤها. والحقنُ
  // هنا سطرٌ واحدٌ في كودٍ مقروء، يبقى ولو استُبدلت الحزمةُ كلُّها.
  // والميزةُ كلُّها في public/schedule.html و schedule.js لا هنا.
  const withSchedule = (src) => src.includes("/schedule-entry.js") ? src
    : src.replace("</body>",
      `<script src="/schedule-entry.js?v=${config.version}" defer></script></body>`);

  // عنوانٌ في الرابط لكلِّ شاشة — يُحقَن كأخيه، فيبقى ولو استُبدلت الحزمة.
  const withNavUrl = (src) => src.includes("/nav-url.js") ? src
    : src.replace("</body>",
      `<script src="/nav-url.js?v=${config.version}" defer></script></body>`);

  // ⚠️ عمودٌ بعرض ٤٤٠ على شاشةٍ عرضُها ١٩٢٠: الحزمةُ مبنيّةٌ للجوّال،
  // فيقرأ مديرُ الموارد البشرية جداولَ الموافقات في شريطٍ ضيّقٍ وسطَ
  // فراغٍ أبيض. والعمودُ مكتوبٌ في سمةِ style لكلِّ حاضنة (maxWidth:440)،
  // فلا يُنال إلّا بمطابقةِ نصِّها — ويُوسَّع فوق ١٠٢٤ وحدَها فلا يمسّ
  // الجوّالَ ولا اللوحيَّ بشيء. وهذا توسيعٌ لا إعادةُ تصميم: الجداولُ
  // تتنفّس، وترتيبُ العناصر كما هو.
  const WIDE_CSS = "<style id=\"sq-wide\">@media (min-width:1024px){"
    + "div[style*=\"max-width: 440px\"]{max-width:860px!important}}</style>";
  const withWide = (src) => src.includes("id=\"sq-wide\"") ? src
    : src.replace("</head>", `${WIDE_CSS}</head>`);

  // ⚠️ حقلُ التاريخ على آيفون: تقريرُ المالك قال إنّ «تاريخ النهاية» يركب
  // على «تاريخ البداية» ويخرج عن الشاشة — بعد إصلاحين قِيسا سليمَين في
  // متصفّحِ سطحِ مكتبٍ بعرض ٣٩٠. والسبب أنّ Safari على iOS يعطي
  // `input[type=date]` عرضًا أصليًّا يفرضه مُنتقيه، ولا ينكمش بـ`flex`
  // ولا بـ`min-width` من داخل السمة. فالقاعدةُ هنا بـ`!important` تغلب
  // السماتِ المضمّنة التي تكتبها الحزمة، ولا تحتاج قياسًا يصيب أو يخطئ:
  // على الشاشة الضيّقة **كلُّ حقلٍ سطرٌ كامل**.
  // ⚠️ والمُحدِّدُ على البنية لا على نصِّ السمة المضمّنة: أوّلُ محاولةٍ
  //    كانت `div[style*="1 1 150px"]` فلم تُطابق شيئًا — لأنّ غلافَ الحقل
  //    `<label>` لا `<div>`، ولأنّ تسلسلَ السمات المضمّنة لا يُعتمد عليه.
  //    والبنيةُ ثابتة: صفٌّ > عمودٌ مرن > label > input. و`:has()` مدعومٌ
  //    في Safari منذ ١٥٫٤ وفي كروم منذ ١٠٥.
  const DATE_CSS = "<style id=\"sq-date-fit\">@media (max-width:520px){"
    + "div:has(> div > label > input[type=\"date\"]){flex-wrap:wrap!important}"
    + "div:has(> label > input[type=\"date\"]){"
    + "flex:1 1 100%!important;min-width:0!important;width:100%!important}"
    + "div[style*=\"1 1 150px\"]{flex:1 1 100%!important;min-width:0!important}"
    + "input[type=\"date\"],input[type=\"time\"],input[type=\"datetime-local\"]{"
    + "display:block!important;width:100%!important;min-width:0!important;"
    + "max-width:100%!important;box-sizing:border-box!important;"
    + "-webkit-appearance:none!important;appearance:none!important}"
    + "}</style>";
  const withDateFit = (src) => src.includes("id=\"sq-date-fit\"") ? src
    : src.replace("</head>", `${DATE_CSS}</head>`);


  // ⚠️ مسحُ بيانات الحساب السابق من الجهاز — يُحقَن كأخويه. والحزمةُ لا
  // تحمل منه إلّا نداءً واحدًا عند الخروج وآخرَ عند الدخول، فيبقى المنطقُ
  // في مصدرٍ مقروءٍ ولو أُعيد بناءُ الحزمة. والتفصيلُ في public/sq-wipe.js.
  const withWipe = (src) => src.includes("/sq-wipe.js") ? src
    : src.replace("</body>",
      `<script src="/sq-wipe.js?v=${config.version}" defer></script></body>`);

  // مدخلُ حاسبة نهاية الخدمة — يُحقَن كإخوته، فيبقى ولو أُعيد بناءُ الحزمة.
  const withEos = (src) => src.includes("/eos-entry.js") ? src
    : src.replace("</body>",
      `<script src="/eos-entry.js?v=${config.version}" defer></script></body>`);

  // ⚠️ تحديثُ التطبيق نفسِه. في الحزمة منطقٌ يكتفي بمحاولةٍ واحدة، وإن
  // خدَمه عاملُ الخدمة القشرةَ المحفوظةَ بقي صاحبُ الجهاز على نسخةٍ قديمة
  // ولا علاجَ إلّا مسحُ بياناتِ المتصفّح بيده — وقد وقع على الآيفون.
  // وهذا الملفّ يستبدل تلك الدالّةَ بتصعيدٍ ثلاثيٍّ وشريطٍ ظاهر، ويُحقَن
  // بعد الحزمة فيغلب تعريفَها. والتفصيلُ في public/sq-update.js.
  const withUpdate = (src) => src.includes("/sq-update.js") ? src
    : src.replace("</body>",
      `<script src="/sq-update.js?v=${config.version}" defer></script></body>`);

  // ⚠️ الطلبُ يُرفع فيظهر في «طلباتي» في الحال: قائمةُ الطلبات تُقرأ من
  // مخزونِ إقلاعٍ عمرُه يومٌ كامل، ولا يُحدَّث إلّا عند تركيب الشاشة —
  // فكان الموظف يرفع طلبًا ولا يراه حتى يُغلق التطبيق ويفتحه.
  // والتفصيلُ في public/sq-fresh.js.
  const withFresh = (src) => src.includes("/sq-fresh.js") ? src
    : src.replace("</body>",
      `<script src="/sq-fresh.js?v=${config.version}" defer></script></body>`);

  // ⚠️ الفراغُ الكاذب: الحزمةُ تبتلع كلَّ عطلٍ في `catch { return null }`،
  //    و`null` تصير `[]`، و`[]` تُرسَم «لا توجد طلبات» — وعلى الخادم ٧٦.
  //    فيُحفَظ آخرُ إقلاعٍ ناجحٍ على الجهاز، ويُردّ بدل الفراغ إن تعذّر
  //    الخادم، ويُقال في شريطٍ ظاهرٍ متى حُفظ ومعه «إعادة المحاولة».
  //    والتفصيلُ في public/sq-truth.js.
  const withTruth = (src) => src.includes("/sq-truth.js") ? src
    : src.replace("</body>",
      `<script src="/sq-truth.js?v=${config.version}" defer></script></body>`);

  // ⚠️ التكبيرُ كان ممنوعًا: `maximum-scale=1.0, user-scalable=no`. ومن
  //    ضعُف بصرُه لا يستطيع تكبيرَ خطٍّ مقاسُه ١٢، ولا حيلةَ له. وiOS
  //    يتجاهل `user-scalable=no` منذ العاشرة أصلًا، فالمنعُ لم يكن يقع
  //    إلّا على أندرويد وسطح المكتب — أي على من يحتاجه.
  //    و`maximum-scale=5` تُبقي حقولَ الإدخال من القفز على iOS.
  const withZoom = (src) => src.replace(
    /<meta name="viewport" content="[^"]*"\s*\/?>/,
    '<meta name="viewport" content="width=device-width, initial-scale=1.0, '
    + 'maximum-scale=5.0, viewport-fit=cover" />');

  // ⚠️ مسارُ الاعتماد: الحزمةُ تحمل جدولَها الخاصَّ وقد تخلّف عن أودو —
  // بلا مرحلة «مدير الموارد البشرية». وهذا السكربتُ يجلب الخريطةَ من أودو
  // ويضعها في window.Sq9flow، والحزمةُ تقرؤها قبل جدولها. والتفصيلُ في
  // public/sq-flow.js.
  const withFlow = (src) => src.includes("/sq-flow.js") ? src
    : src.replace("</body>",
      `<script src="/sq-flow.js?v=${config.version}" defer></script></body>`);

  // ⚠️ وعهدُ الموظف: خدماتُ «إرجاع» و«فقدان» و«صيانة» و«استبدال» كانت
  // تُرسَل بلا عهدةٍ مقصودة، فيُنشئ أودو عهدةً جديدةً لكلِّ طلبٍ منها.
  // والتفصيلُ في public/sq-custody.js.
  const withCustody = (src) => src.includes("/sq-custody.js") ? src
    : src.replace("</body>",
      `<script src="/sq-custody.js?v=${config.version}" defer></script></body>`);

  // ⚠️ الحضورُ الذكيُّ بالوجه: شاشةُ البصمة في الحزمة، فيُعترَض نداؤها —
  // تحدّي حيويةٍ ثمّ بصمةُ وجهٍ تُضاف إلى الحمولة، والحكمُ في أودو. ومن
  // تعذّر عليه ذلك تمضي بصمتُه موسومةً. والتفصيلُ في public/sq-face.js.
  const withFace = (src) => src.includes("/sq-face.js") ? src
    : src.replace("</body>",
      `<script src="/sq-face.js?v=${config.version}" defer></script></body>`);
  // ⚠️ وأرقامُ الكاشِ اليدويّة تتبع النسخةَ أيضًا. كانت `?v=2` ثابتةً بيدٍ
  // في وسم كلِّ سكربت، فتعديلُ `push.js` أو `i18n.js` لا يبلغ الأجهزةَ حتى
  // يُبدَّل الرقمُ معه — ونسيانُه لا يشتكي، يبقى الموظفُ على السكربت القديم
  // بلا أثرٍ ظاهر. (وقع فعلًا مع `join.js`.) فصارت كلُّها من package.json.
  const bust = (src) => src.replace(
    /(src="\/(?:viewer|chpw|push|live|i18n)\.js)\?v=[^"]*"/g,
    `$1?v=${config.version}"`);
  // ⚠️ حاجزُ الكلمة الأوليّة: الخادمُ يَردُّ كلَّ مسارٍ بـ403 ما دام الحاجزُ
  // قائمًا — وهذا هو المنعُ. وهذه الطبقةُ وجهُه، فبلاها يرى الموظفُ تطبيقًا
  // يَرفض كلَّ شيءٍ بلا سببٍ مفهوم. والتفصيلُ في public/sq-pw.js.
  //
  // ⚠️ وهو آخرُ المحقونين عمدًا: يلفُّ `fetch` كما يلفُّه sq-face، فيلزم أن
  // يكون الأخيرَ ليرى ردودَ من قبله — وهو من يُقرّر إن كان التطبيقُ يُستعمل
  // أصلًا، فلا معنى لأن يسبقه غيرُه في القرار.
  const withPw = (src) => src.includes("/sq-pw.js") ? src
    : src.replace("</body>",
      `<script src="/sq-pw.js?v=${config.version}" defer></script></body>`);
  const indexHtml = withPw(withFace(withCustody(withFlow(withTruth(withFresh(withUpdate(
    withDateFit(withEos(withWipe(withWide(withNavUrl(withSchedule(withZoom(
      bust(stamp(fs.readFileSync(frontendPath, "utf8")))))))))))))))));
  const swSource = stamp(fs.readFileSync(path.join(publicDir, "sw.js"), "utf8"));
  console.log(`📦 نسخة التطبيق المنشورة: ${config.version}`);

  // عامل الخدمة يجب ألّا يُخزَّن طويلًا: المتصفح يقارنه بالخادم ليكتشف نسخة
  // جديدة، فتخزينه يعني بقاء الموظفين على نسخة قديمة بعد كل نشر.
  app.get("/sw.js", (req, res) => {
    res.set("Cache-Control", "no-cache, must-revalidate");
    res.type("application/javascript").send(swSource);
  });
  // بعض إصدارات express لا تعرف امتداد webmanifest فتُرسله نصًّا عاديًا
  // فيتجاهله المتصفح ولا يظهر عرض التثبيت
  app.get("/manifest.webmanifest", (req, res) => {
    res.type("application/manifest+json");
    res.sendFile(path.join(publicDir, "manifest.webmanifest"));
  });
  // الصفحة تُرسَل من الذاكرة بنسختها المحقونة. و index:false يمنع
  // express.static من تقديم الملف الخام قبل أن نصل إليه.
  const sendApp = (req, res) => {
    // no-cache لا no-store: المتصفّح يسأل «هل تغيّرت؟» فيردّ الخادم 304 بلا
    // جسم حين لا تتغيّر — بدل تنزيل الصفحة كاملة في كل فتحة. والتحديث يبقى
    // فوريًّا لأن الردّ لا يُستعمل بلا مراجعة.
    res.set("Cache-Control", "no-cache");
    res.type("html").send(indexHtml);
  };
  // ⚠️ موقع ملفّ الموظف قبل التقاط التطبيق لكل المسارات: صفحةٌ مستقلّة
  // بهوية الشركة يفتحها من لا حساب له — ولو تُركت لالتقطها app.get("*")
  // فعرض التطبيق مكانها وطلب تسجيل دخول.
  const joinHtml = path.join(publicDir, "join.html");
  if (fs.existsSync(joinHtml)) {
    const sendJoin = (req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(joinHtml);
    };
    app.get("/join", sendJoin);
    app.get("/join/:token", sendJoin);
    // على نطاق البيانات الصفحةُ هي الجذر: من يفتح data.sharqiaa-tech.net
    // يجد النموذج مباشرةً بلا /join ولا رمزٍ في الرابط.
    app.get("/", (req, res, next) =>
      (String(req.hostname || "").toLowerCase() === DATA_HOST ? sendJoin(req, res) : next()));
  }

  // ⚠️ صفحةُ الدعم الفني قبل التقاط التطبيق لكل المسارات، كصفحة البيانات:
  // يفتحها من لا حساب له — أو من تعطّل جهازُه فلا يستطيع فتح التطبيق
  // أصلًا، وهي الحالُ التي فُتحت لأجلها.
  const supportHtml = path.join(publicDir, "support.html");

  // ⚠️ حاسبةُ نهاية الخدمة صفحةٌ مستقلّةٌ بمصدرٍ مقروء (eos.html + eos.js)،
  // تُفتح طبقةً داخل التطبيق لا بالانتقال إليها. ومسارُها هنا **قبل**
  // التقاط الواجهة لكلِّ المسارات، وإلّا عرض التطبيقُ نفسَه مكانَها.
  // ⚠️ وهي محروسةٌ بالجلسة: تقرأ تاريخَ التعيين من /api/employee/me،
  // والحسابُ كلُّه في المتصفّح — لا يُرسَل أجرٌ ولا يُحفَظ.
  const eosHtml = path.join(publicDir, "eos.html");
  if (fs.existsSync(eosHtml)) {
    app.get("/eos", requireAuth, (req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(eosHtml);
    });
  }

  // ⚠️ تسجيلُ الوجه صفحةٌ مستقلّة: الموافقةُ نصٌّ يُقرأ قبل أن يُصوَّر أحد،
  // والتصويرُ ثلاثُ لقطاتٍ بكاميرا — وكلاهما لا يُضاف إلى حزمةٍ مبنيّةٍ بلا
  // مصدر. والتفصيلُ في public/face.html.
  const faceHtml = path.join(publicDir, "face.html");
  if (fs.existsSync(faceHtml)) {
    app.get("/face", requireAuth, (req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(faceHtml);
    });
  }
  if (fs.existsSync(supportHtml)) {
    const sendSupport = (req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(supportHtml);
    };
    app.get("/support", sendSupport);
    app.get("/it", sendSupport);
    // على نطاق الدعم الصفحةُ هي الجذر: من يفتح it.sharqiaa-tech.net يجد
    // نموذجَ البلاغ مباشرةً بلا مسارٍ يُكتب بعده.
    app.get("/", (req, res, next) =>
      (String(req.hostname || "").toLowerCase() === IT_HOST ? sendSupport(req, res) : next()));
  }


  // ⚠️ صفحةُ «جدولي» قبل التقاط التطبيق لكلّ المسارات، كصفحتَي البيانات
  // والدعم: هي ميزةٌ كاملةٌ بمصدرٍ مقروءٍ خارجَ الحزمة المُصغَّرة. ولو
  // تُركت لالتقطها app.get("*") فعُرض التطبيقُ مكانها.
  //
  // ⚠️ ولا حارسَ جلسةٍ على الصفحة نفسِها: هي قشرةٌ فارغة، وكلُّ بيانةٍ
  // فيها تأتي من /api/schedule/* وهي محروسةٌ بـrequireAuth. ومن فتحها
  // بلا جلسةٍ يردُّه سكربتُها إلى الجذر عند أوّل نداء — وهذا أهونُ من
  // حارسٍ يردُّ من فتح الرابط من إشعارٍ قبل أن تُحمَّل الكوكي.
  const scheduleHtml = path.join(publicDir, "schedule.html");
  if (fs.existsSync(scheduleHtml)) {
    const sendSchedule = (req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(scheduleHtml);
    };
    app.get("/schedule", sendSchedule);
    app.get("/schedule/:view", sendSchedule);
  }
  app.get("/", sendApp);
  app.get("/index.html", sendApp);
  app.use(express.static(publicDir, { index: false }));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    sendApp(req, res);
  });
}

// معالج الأخطاء الموحّد — الواجهة تتوقّع { error }
app.use((err, req, res, next) => {
  const status = err instanceof AppError ? err.status : 500;
  if (status >= 500) console.error("❌", err);
  // ⚠️ و`code` يخرج مع الرسالة: الواجهةُ تحتاج أن تُفرّق «غيّر كلمتك أوّلًا»
  //    عن «لا تملك الصلاحية» — وكلاهما 403 ورسالةٌ عربيّة. والتفريقُ
  //    بمقارنة نصِّ الرسالة يَكسِر أوّلَ ما تُحرَّر كلمةٌ فيها.
  res.status(status).json({
    error: err.message || "خطأ غير متوقّع",
    ...(err.code ? { code: err.code } : {}),
  });
});

async function start() {
  warnConfig();
  await seedAdminIfEmpty();
  const server = app.listen(config.port, () => {
    console.log(`✅ خادم «العباءة الشرقية» v${config.version} يعمل على المنفذ ${config.port} — الوضع: ${config.testMode ? "اختبار (fixtures)" : "Odoo مباشر"}`);
    // خزنُ الإقلاع في الذاكرة، فكلُّ نشرةٍ تُفرغه وأوّلُ فتحةٍ بعدها بطيئة.
    // فيُسخَّن إقلاعُ آخرِ مَن دخلوا بعد أن يستقرَّ الخادم — بمهلٍ بينهم.
    if (!config.testMode) {
      // مسارُ الاعتماد أوّلًا وقبل التسخين: هو ما تُبنى عليه كلُّ شاشةِ
      // طلبٍ، ونداؤه واحدٌ خفيف. وبلاه يُخدَم أوّلُ إقلاعٍ من نسخة الطوارئ.
      setTimeout(() => {
        import("./odooActions.js")
          .then((m) => m.warmFlowMap())
          .catch((e) => console.warn("⚠️ تعذّرت قراءةُ مسار الاعتماد:", e.message));
      }, 3000).unref();
      setTimeout(() => {
        import("./routes/home.js")
          .then((m) => m.warmRecent({ count: 5, gapMs: 9000 }))
          .catch((e) => console.warn("⚠️ تعذّر التسخين:", e.message));
      }, 20000).unref();
    }
  });

  // إيقاف نظيف: ينهي الطلبات الجارية بدل قتلها في منتصف الكتابة على القرص
  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => {
      console.log(`↩️ استلمت ${sig} — إيقاف نظيف…`);
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 8000).unref();
    });
  }
  // لا تُسقط العملية بصمت على وعد مرفوض غير ملتقَط
  process.on("unhandledRejection", (e) => console.error("❌ وعد مرفوض غير ملتقَط:", e));
}
start();
