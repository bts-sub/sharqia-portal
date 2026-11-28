// ===========================================================================
// routes/settings.js — حالة الاتصال ووضع الاختبار (لشاشة الإعدادات)
//   GET  /api/settings               → { testMode, connection, odoo }
//   POST /api/settings/test-mode     { enabled }        (مدير النظام فقط)
//   POST /api/settings/test-connection                  فحص فعلي للاتصال
//   POST /api/settings/disconnect                       مسح بيانات أودو والعودة للاختبار
// ===========================================================================
import { Router } from "express";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { getSettings, setTestMode, isTestMode, setProfileGateMode, setNotifGateMode, setGeneralGate } from "../lib/settings.js";
import { connectionStatus, testConnection, clearUidCache } from "../lib/odooClient.js";
import { maskCreds, clearCreds } from "../lib/odooCreds.js";
import { FX_VERSION } from "../fixtures.js";

const router = Router();
router.use(requireAuth);

router.get("/settings", (req, res) => {
  // بيانات خادم Odoo (الرابط/القاعدة/المستخدم) لا تُعرض إلا لمن يديرها فعلًا —
  // شاشة الإعدادات محصورة بالأدمن أصلًا، وبقية الأدوار لا تحتاجها.
  const isAdmin = ["admin", "hr"].includes(req.user.role);
  res.json({
    ...getSettings(),
    ...(isAdmin ? { odoo: maskCreds() } : {}), // بدون باسورد في كل الأحوال
    connection: isTestMode()
      ? { connected: false, mode: "test", odooVersion: FX_VERSION }
      : { ...connectionStatus(), mode: "odoo" },
  });
});

// POST /api/settings/profile-gate { mode: "block" | "warn" } — مدير النظام فقط
router.post("/settings/profile-gate", requireRole("admin"), (req, res) => {
  res.json({ ok: true, profileGate: setProfileGateMode(req.body?.mode) });
});

// POST /api/settings/general-gate { mode: "open" | "block" } — مدير النظام فقط
//   «الطلب العامّ» هو البابُ الذي يسأل به الموظفُ عن نقص ملفّه، فيبقى
//   مفتوحًا افتراضيًّا ولو شُغّل منعُ الملفّ الناقص.
router.post("/settings/general-gate", requireRole("admin"), (req, res) => {
  res.json({ ok: true, generalGate: setGeneralGate(req.body?.mode) });
});

// POST /api/settings/notif-gate { mode: "block" | "warn" } — مدير النظام فقط
router.post("/settings/notif-gate", requireRole("admin"), (req, res) => {
  res.json({ ok: true, notifGate: setNotifGateMode(req.body?.mode) });
});

router.post("/settings/test-mode", requireRole("admin"), (req, res) => {
  const enabled = setTestMode(!!req.body?.enabled);
  clearUidCache();
  res.json({ testMode: enabled });
});

router.post("/settings/test-connection", requireRole("admin", "hr"), async (req, res, next) => {
  try {
    if (isTestMode()) return res.json({ ok: true, mode: "test", odooVersion: FX_VERSION });
    const r = await testConnection();
    res.json({ ok: true, mode: "odoo", odooVersion: r.odooVersion });
  } catch (e) { next(e); }
});

// فصل أودو: مسح البيانات المحفوظة والعودة لوضع الاختبار
router.post("/settings/disconnect", requireRole("admin"), (req, res) => {
  clearCreds();
  clearUidCache();
  setTestMode(true);
  res.json({ ok: true, testMode: true, odoo: maskCreds() });
});

export default router;
