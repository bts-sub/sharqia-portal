// أنواعُ الإجازات: أرشفةُ الأجنبيِّ ودمجُ المكرَّر.
//
// ⚠️ الوضعُ الافتراضيُّ **معاينةٌ لا تكتب شيئًا**. والتنفيذُ بـ`--apply` وحدَه.
// ⚠️ ولا حذفَ أبدًا — أرشفةٌ فقط (active=False)، فالسجلُّ التاريخيُّ يبقى:
//    إجازةٌ قديمةٌ على نوعٍ مؤرشفٍ تظلّ في «سجل إجازاتي»، والبوابةُ تُخفيه
//    من شاشة الرصيد وحدَها (leave.balanceByType يستبعد المؤرشف).
//
// القاعدة: لا يُؤرشَف نوعٌ عليه إجازةٌ أو مخصَّصٌ واحد — مهما كان اسمُه.
import * as odoo from "../src/lib/odooClient.js";

const APPLY = process.argv.includes("--apply");
const AR = /[؀-ۿ]/;                      // فيه حرفٌ عربيٌّ = من لائحتنا

const types = await odoo.searchRead("hr.leave.type", [], ["name", "active"],
  { limit: 500, order: "id", context: { active_test: false } });

// الاستخدامُ الفعليُّ لكلِّ نوع — إجازاتٍ ومخصَّصاتٍ، بأيِّ حالة
const grp = async (model) => {
  const m = new Map();
  const g = await odoo.execKw(model, "read_group", [[], ["id"], ["holiday_status_id"]],
    { lazy: false });
  (g || []).forEach((x) => {
    const id = Array.isArray(x.holiday_status_id) ? x.holiday_status_id[0] : 0;
    if (id) m.set(id, (m.get(id) || 0) + (x.__count ?? 0));
  });
  return m;
};
const uL = await grp("hr.leave"), uA = await grp("hr.leave.allocation");
const use = (t) => (uL.get(t.id) || 0) + (uA.get(t.id) || 0);

// ── التصنيف ──────────────────────────────────────────────────────────
const keep = [], arch = [], frozen = [];
for (const t of types) {
  if (!t.active) { frozen.push(t); continue; }
  if (use(t) > 0) { keep.push({ ...t, why: `عليه ${uL.get(t.id) || 0} إجازة و${uA.get(t.id) || 0} مخصَّصًا` }); continue; }
  if (AR.test(t.name)) { keep.push({ ...t, why: "من لائحة المنشأة (اسمٌ عربيّ)" }); continue; }
  arch.push({ ...t, why: "أجنبيٌّ أو مكرَّرٌ بلا أيِّ استخدام" });
}

// ── المكرَّرُ بالاسم بين الباقي ───────────────────────────────────────
const byName = new Map();
keep.forEach((t) => {
  const k = t.name.trim();
  if (!byName.has(k)) byName.set(k, []);
  byName.get(k).push(t);
});
const dupes = [...byName.entries()].filter(([, v]) => v.length > 1);

const pad = (s, n) => String(s).padEnd(n);
console.log(`\n══ قبل ══  ${types.length} نوعًا · نشطٌ ${types.filter((t) => t.active).length} · مؤرشفٌ ${frozen.length}`);
console.log(`أسماءٌ فريدةٌ بين النشطة: ${new Set(types.filter((t) => t.active).map((t) => t.name.trim())).size}`);

console.log(`\n── يبقى (${keep.length}) ──`);
keep.sort((a, b) => use(b) - use(a))
  .forEach((t) => console.log(`  ${pad(t.id, 5)} ${pad(t.name, 42)} ${t.why}`));

console.log(`\n── يُؤرشَف (${arch.length}) — كلُّها صفرُ إجازاتٍ وصفرُ مخصَّصات ──`);
arch.forEach((t) => console.log(`  ${pad(t.id, 5)} ${t.name}`));

console.log(`\n── مؤرشفٌ أصلًا (${frozen.length}) — يُترك كما هو ──`);
frozen.forEach((t) => console.log(`  ${pad(t.id, 5)} ${t.name}`));

if (dupes.length) {
  console.log(`\n⚠️ مكرَّرٌ بالاسم يبقى بعد الأرشفة (${dupes.length}):`);
  dupes.forEach(([n, v]) => console.log(`  «${n}» → ${v.map((x) => x.id + (use(x) ? `(مستخدَم ${use(x)})` : "(فارغ)")).join(" · ")}`));
}

console.log(`\n══ بعد ══  نشطٌ ${keep.length} · مؤرشفٌ ${frozen.length + arch.length}`);
console.log(`والبوابةُ تعرض في قائمة الاختيار: ${keep.length} نوعًا بدل ${types.filter((t) => t.active).length}.`);

if (!APPLY) {
  console.log("\n— معاينةٌ فقط. لم يُكتب شيء. التنفيذ: node tools/leave-types-cleanup.mjs --apply");
  process.exit(0);
}

// ── التنفيذ ──────────────────────────────────────────────────────────
// حارسٌ أخيرٌ قبل الكتابة: يُعاد حسابُ الاستخدام لكلِّ ما سيُؤرشَف، فلا
// يُؤرشَف نوعٌ سُجِّلت عليه إجازةٌ بين المعاينة والتنفيذ.
const ids = arch.map((t) => t.id);
const uL2 = await grp("hr.leave"), uA2 = await grp("hr.leave.allocation");
const risky = ids.filter((id) => (uL2.get(id) || 0) + (uA2.get(id) || 0) > 0);
if (risky.length) {
  console.log("⛔ توقّف: صار على هذه الأنواع استخدامٌ بعد المعاينة — " + risky.join(", "));
  process.exit(2);
}
await odoo.write("hr.leave.type", ids, { active: false });
const after = await odoo.searchRead("hr.leave.type", [], ["name"], { limit: 500 });
console.log(`\n✓ أُرشِف ${ids.length} نوعًا. النشطُ الآن: ${after.length}`);
after.forEach((t) => console.log(`  ${pad(t.id, 5)} ${t.name}`));
