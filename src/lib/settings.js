// ===========================================================================
// settings.js — إعدادات وقت التشغيل القابلة للتغيير من واجهة الإعدادات
//   testMode: يُهيّأ من TEST_MODE في .env، ويمكن تبديله يدويًا وحفظه على القرص.
// ===========================================================================
import { readAll, writeAll } from "./store.js";
import { config } from "../config.js";

const KEY = "settings";
let cache = null;

function load() {
  if (cache) return cache;
  const saved = readAll(KEY, null);
  cache = saved && typeof saved === "object" && !Array.isArray(saved)
    ? saved
    : { testMode: config.testMode };
  return cache;
}

export function getSettings() {
  return { ...load() };
}
export function isTestMode() {
  return !!load().testMode;
}
/**
 * شرط اكتمال الملف قبل الطلبات: "block" يمنع، و"warn" يعرض النسبة وما ينقص
 * بلا منع. الافتراضي warn: تشغيل المنع وأغلب الملفات ناقصةٌ من جهة الموارد
 * البشرية يوقف كل الطلبات دفعةً واحدة.
 */
export function profileGateMode() {
  return load().profileGate === "block" ? "block" : "warn";
}
export function setProfileGateMode(mode) {
  const s = load();
  s.profileGate = mode === "block" ? "block" : "warn";
  writeAll(KEY, s);
  cache = s;
  return s.profileGate;
}

/**
 * وبابٌ واحدٌ يبقى مفتوحًا ولو شُغّل المنع: **الطلبُ العامّ**.
 *
 * ⚠️ أكثرُ ما ينقص الملفّاتَ ليس من يدِ الموظف: المديرُ المباشر والقسمُ
 * ورصيدُ الإجازات تملؤها الموارد البشرية. فمنعُ الطلبات كلِّها على ملفٍّ
 * ناقصٍ يحبس الموظفَ عن البابِ الذي يسأل به عن نقصه — وهو الطلبُ العامّ.
 * (و«تحديث البيانات» مفتوحٌ دائمًا لأنه طريقُ الإكمال.)
 *
 * الافتراضي: مفتوح. والإدارةُ تُغلقه من شاشة الإعدادات إن أرادت.
 */
export function generalGateOpen() {
  return load().generalGate !== "block";
}
export function setGeneralGate(mode) {
  const s = load();
  s.generalGate = mode === "block" ? "block" : "open";
  writeAll(KEY, s);
  cache = s;
  return s.generalGate;
}

/**
 * شرط تفعيل الإشعارات: "block" يمنع استعمال التطبيق حتى تُفعَّل، و"warn"
 * يعرض شريط تنبيهٍ فقط. الافتراضي block بقرار الإدارة: الإشعار هو ما يُبلِّغ
 * الموظف بمحضر التحقيق والطلب العاجل، وتركُه اختياريًّا يُبطل المهل.
 * ومدير النظام مستثنًى دائمًا — وإلا لحُبس من يملك المفتاح خارج مفتاحه.
 */
export function notifGateMode() {
  return load().notifGate === "warn" ? "warn" : "block";
}
export function setNotifGateMode(mode) {
  const s = load();
  s.notifGate = mode === "warn" ? "warn" : "block";
  writeAll(KEY, s);
  cache = s;
  return s.notifGate;
}

export function setTestMode(v) {
  const s = load();
  s.testMode = !!v;
  writeAll(KEY, s);
  cache = s;
  return s.testMode;
}
