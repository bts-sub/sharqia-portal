// ===========================================================================
// tools/eos-check.mjs — أمثلةُ المالك للحاسبة، تُفحص بالأرقام لا بالنظر.
//
// ⚠️ تُحمَّل دالّةُ الحساب من public/eos.js نفسِه لا من نسخةٍ ثانية: نسختان
//    تفترقان يومَ يُعدَّل إحداهما، فيمرّ الفحصُ على كودٍ لا يعمل.
// التشغيل: node tools/eos-check.mjs
// ===========================================================================
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const src = fs.readFileSync(path.join(process.cwd(), 'public', 'eos.js'), 'utf8');
const sandbox = { window: {}, document: undefined, fetch: undefined, Intl, Date, Math, Number, String, Object };
vm.createContext(sandbox);
new vm.Script(src, { filename: 'eos.js' }).runInContext(sandbox);
const { computeEos } = sandbox.window.SQ_EOS;

// تاريخٌ يبعد عن البداية عددًا من الأيام — الأمثلةُ بالسنوات، والسنةُ ٣٦٥.
const START = '2010-01-01';
const after = (days) => {
  const d = new Date(START + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

const WAGE = 10000;
const CASES = [
  ['٣ سنوات · انتهاء عقد', 3 * 365, 'expiry', 15000],
  ['٣ سنوات · استقالة', 3 * 365, 'resign', 5000],
  ['٧ سنوات · استقالة', 7 * 365, 'resign', 30000],
  ['١٢ سنة · استقالة', 12 * 365, 'resign', 95000],
  ['سنة ونصف · استقالة', Math.round(1.5 * 365), 'resign', 0],
  // وحالاتٌ أضفتُها لتغطية ما لم تذكره الأمثلة
  ['٣ سنوات · المادة ٨٠', 3 * 365, 'art80', 0],
  ['سنة · قوّة قاهرة (٨٧)', 365, 'force', 5000],
  ['٦ أشهر · إنهاء من صاحب العمل', 183, 'employer', 2506.85],
  ['١٠ سنوات بالضبط · استقالة', 10 * 365, 'resign', 75000],
  ['٥ سنوات بالضبط · استقالة', 5 * 365, 'resign', 16666.67],
];

let bad = 0;
for (const [name, days, reason, want] of CASES) {
  const r = computeEos(START, after(days), WAGE, reason);
  const got = Math.round(r.due * 100) / 100;
  const ok = Math.abs(got - want) < 0.01;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(34)} المتوقَّع ${want}  الناتج ${got}`);
}
console.log('');
console.log(bad ? `RESULT: ${CASES.length - bad}/${CASES.length} — ${bad} خطأ`
  : `RESULT: ${CASES.length}/${CASES.length} — كلُّ الأمثلة تطابق`);
process.exit(bad ? 1 : 0);
