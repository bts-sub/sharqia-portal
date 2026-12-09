// ===========================================================================
// tools/leave-rules-report.mjs — جدولُ أنواع الإجازات وقاعدةِ كلِّ نوع.
//
// ⚠️ قراءةٌ محضة: لا يكتب في أودو حرفًا. غرضُه أن يراجعه المالكُ مع
//    الموارد البشرية قبل أن تُثبَّت القواعدُ في الشاشة.
// ⚠️ والمصدرُ أودو لا الكود: السقفُ والرصيدُ يُقرآن من إعداد النوع
//    (`hr.leave.type`) — فمن كتبهما في الحزمة ثبَّت رقمًا يتبدّل في أودو
//    ولا يتبدّل عنده.
// التشغيل داخل الحاوية: node tools/leave-rules-report.mjs
// ===========================================================================
import * as odoo from '../src/lib/odooClient.js';

const EMP = Number(process.argv[2] || 0);   // اختياريّ: رصيدُ موظفٍ بعينه

const fields = ['name', 'requires_allocation', 'allocation_validation_type',
  'leave_validation_type', 'company_id', 'active', 'time_type',
  'max_allowed_negative', 'allows_negative'];

const have = await odoo.execKw('hr.leave.type', 'fields_get', [[], ['string', 'type']]);
const ask = fields.filter((f) => have[f]);
for (const extra of ['sharqia_max_days', 'max_days', 'sharqia_needs_doc', 'sharqia_unpaid'])
  if (have[extra]) ask.push(extra);

const types = await odoo.searchRead('hr.leave.type', [], ask, { limit: 200, order: 'name' });

// الرصيدُ لموظفٍ بعينه — إن طُلب
const left = new Map();
if (EMP) {
  try {
    const rows = await odoo.execKw('hr.leave.type', 'get_allocation_data_request', [[]], {
      context: { employee_id: EMP },
    });
    for (const r of (rows || [])) left.set(r.id, r);
  } catch (e) {
    console.warn('⚠️ تعذّرت قراءةُ الأرصدة:', e.message);
  }
}

const DOC = /مرض|وفاة|زواج|أمومة|وضع|ولادة|حج/;
const UNPAID = /بدون راتب|بدون أجر|غير مدفوع/;

console.log('| النوع | نشط؟ | رصيد؟ | مرفقٌ إجباريّ | ملاحظة |');
console.log('|---|---|---|---|---|');
let n = 0;
for (const t of types) {
  if (t.active === false) continue;
  n++;
  const nm = String(t.name || '').trim();
  const needsAlloc = t.requires_allocation && t.requires_allocation !== 'no';
  const doc = DOC.test(nm);
  const unpaid = UNPAID.test(nm);
  const note = [
    unpaid ? 'بلا رصيد — تُخصم من الراتب' : '',
    t.allows_negative ? 'يسمح بالسالب' : '',
    (have.sharqia_max_days && t[ 'sharqia_max_days']) ? `سقف ${t.sharqia_max_days} يومًا` : '',
  ].filter(Boolean).join(' · ') || '—';
  console.log(`| ${nm} | نعم | ${needsAlloc ? 'نعم' : 'لا'} | ${doc ? 'نعم' : 'لا'} | ${note} |`);
}
console.log('');
console.log(`الأنواعُ النشطة: ${n} من ${types.length}`);
console.log('');
console.log('⚠️ عمودُ «مرفقٌ إجباريّ» مُستنتَجٌ من اسم النوع (مرض/وفاة/زواج/أمومة/حج)');
console.log('   لأنّه ليس حقلًا في أودو. وهذا هو الذي يحتاج مراجعةَ الموارد البشرية:');
console.log('   إن أُقرّ، فالأصوبُ حقلٌ في `hr.leave.type` لا نمطٌ على الاسم.');
console.log('⚠️ وعمودُ «رصيد؟» من `requires_allocation` في أودو — وهو المصدر.');
