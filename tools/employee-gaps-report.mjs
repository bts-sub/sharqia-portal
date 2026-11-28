// تقريرُ نواقصِ ملفّات الموظفين — قراءةٌ محضةٌ تُخرج ملفًّا واحدًا.
// ⚠️ لا كتابةَ في أودو. والمعاييرُ هي نفسُها التي تحاسب بها البوابةُ الموظفَ
//    في «نسبة اكتمال الملف»، ومعها رصيدُ الإجازات (وهو خارجَها).
import fs from "fs";
import * as odoo from "../src/lib/odooClient.js";

const EF = ["name", "parent_id", "mobile_phone", "work_phone", "private_phone",
  "primary_bank_account_id", "department_id", "job_title", "work_email",
  "sharqia_hire_date", "identification_id", "permit_no", "registration_number",
  "birthday", "marital"];

const emps = await odoo.searchRead("hr.employee", [["active", "=", true]], EF,
  { limit: 2000, order: "name" });
const deps = await odoo.searchRead("hr.department", [], ["name", "manager_id"],
  { limit: 200, context: { active_test: false } });
const depNames = new Set(deps.map((d) => String(d.name || "").trim()));
const pus = await odoo.searchRead("sharqia.portal.user", [],
  ["login", "employee_id", "has_signature", "role"], { limit: 2000 });
const sig = new Map(), acct = new Map();
pus.forEach((p) => {
  const e = p.employee_id?.[0]; if (!e) return;
  sig.set(e, !!p.has_signature); acct.set(e, p.login);
});
const allocs = await odoo.searchRead("hr.leave.allocation",
  [["state", "=", "validate"]], ["employee_id", "number_of_days"], { limit: 5000 });
const bal = new Map();
allocs.forEach((a) => {
  const e = a.employee_id?.[0]; if (!e) return;
  bal.set(e, (bal.get(e) || 0) + (a.number_of_days || 0));
});

// ── سجلّاتٌ ليست أشخاصًا: اسمُها اسمُ قسمٍ أو فرعٍ أو حسابٍ تقنيّ ──────
const TECH = /^(administrator|sara|odoobot|public user|default user)$/i;
const notPerson = (e) => {
  const n = String(e.name || "").trim();
  if (TECH.test(n)) return "حسابٌ تقنيّ";
  if (/^فرع\b/.test(n)) return "اسمُ فرعٍ لا شخص";
  if (depNames.has(n)) return "اسمُ قسمٍ لا شخص";
  if (/يُحذف|تجريب|قياس|test/i.test(n)) return "سجلُّ تجربة";
  return "";
};
// ── مكرَّرٌ بالاسم ─────────────────────────────────────────────────────
const nameCount = new Map();
emps.forEach((e) => {
  const k = String(e.name || "").trim();
  nameCount.set(k, (nameCount.get(k) || 0) + 1);
});

const rows = [];
const tally = { mgr: 0, bal: 0, phone: 0, iban: 0, sig: 0, dept: 0, id: 0, hire: 0 };
let people = 0, noise = 0, complete = 0;
for (const e of emps) {
  const flag = notPerson(e);
  if (flag) noise++; else people++;
  const m = {
    mgr: !e.parent_id,
    bal: !(bal.get(e.id) > 0),
    phone: !(e.mobile_phone || e.work_phone || e.private_phone),
    iban: !e.primary_bank_account_id,
    sig: sig.get(e.id) !== true,
    dept: !e.department_id,
    id: !(e.identification_id || e.permit_no),
    hire: !e.sharqia_hire_date,
  };
  if (!flag) Object.keys(tally).forEach((k) => { if (m[k]) tally[k]++; });
  const n = Object.values(m).filter(Boolean).length;
  if (!flag && n === 0) complete++;
  const notes = [flag, nameCount.get(String(e.name || "").trim()) > 1 ? "اسمٌ مكرَّر" : "",
    acct.has(e.id) ? "" : "بلا حساب بوابة"].filter(Boolean).join(" · ");
  rows.push({
    id: e.id, name: e.name, dept: e.department_id?.[1] || "",
    job: e.job_title || "", mgr: e.parent_id?.[1] || "",
    m, n, notes, bal: bal.get(e.id) || 0, login: acct.get(e.id) || "",
  });
}

const line = (k, v) => console.log(String(k).padEnd(34) + " " + v);
line("سجلّاتٌ نشطةٌ في hr.employee", emps.length);
line("منها أشخاصٌ", people);
line("ومنها ليست أشخاصًا (تُراجَع)", noise);
line("ملفٌّ كاملٌ بلا أيِّ نقص", complete + " من " + people);
console.log("\n── النواقصُ بين الأشخاص (" + people + ") ──");
line("بلا مديرٍ مباشر", tally.mgr);
line("بلا رصيدِ إجازاتٍ معتمد", tally.bal);
line("بلا جوّال", tally.phone);
line("بلا آيبان", tally.iban);
line("بلا توقيعٍ معتمد", tally.sig);
line("بلا قسم", tally.dept);
line("بلا رقمِ هويةٍ أو إقامة", tally.id);
line("بلا تاريخِ تعيين", tally.hire);

// ── الملفّ: مفصولٌ بفاصلةٍ منقوطةٍ (إكسل العربيّ) وبعلامة BOM ─────────
const H = ["الرقم", "الاسم", "القسم", "المسمّى", "المدير المباشر",
  "مدير؟", "رصيد؟", "جوال؟", "آيبان؟", "توقيع؟", "قسم؟", "هوية؟", "تعيين؟",
  "عددُ النواقص", "أيام الرصيد", "حساب البوابة", "ملاحظة"];
const yn = (b) => (b ? "ناقص" : "تمّ");
const esc = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
const body = rows
  .sort((a, b) => (a.notes ? 1 : 0) - (b.notes ? 1 : 0) || b.n - a.n
    || String(a.name).localeCompare(String(b.name), "ar"))
  .map((r) => [r.id, r.name, r.dept, r.job, r.mgr,
    yn(r.m.mgr), yn(r.m.bal), yn(r.m.phone), yn(r.m.iban), yn(r.m.sig),
    yn(r.m.dept), yn(r.m.id), yn(r.m.hire), r.n, r.bal, r.login, r.notes]
    .map(esc).join(";"));
fs.writeFileSync("/tmp/emp_gaps.csv",
  "﻿" + [H.map(esc).join(";"), ...body].join("\r\n") + "\r\n", "utf8");
console.log("\nكُتب: /tmp/emp_gaps.csv — " + rows.length + " سطرًا");
