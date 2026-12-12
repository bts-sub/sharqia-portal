#!/usr/bin/perl
# ===========================================================================
# patch-shift-merge.pl — دمجُ «تغيير جدول العمل» في «تغيير وردية أو ساعات
# دوام»، والخدمةُ الناتجة «تغيير الوردية وجدول الدوام».
#
# الحزمةُ مبنيّةٌ بلا مصدر، فالتعديلُ رقعٌ على نصٍّ بعينه: كلُّ مرساةٍ تُعدّ
# قبل الكتابة، وإن لم تكن مرّةً واحدةً بالضبط تُرفض الرقعةُ كلُّها.
#
# ما يتغيّر:
#   · أيامُ العمل: أزرارُ الأحد ← السبت بدل نصٍّ حرّ.
#   · يُقبل تغييرُ الوقت وحدَه، أو الأيامِ وحدَها، أو كليهما.
#   · «الموقع» لا يظهر فارغًا.
#   · مرفقاتٌ (اختيارية) + كارتُ «توقيع الموظف» + زرُّ إرسالٍ ثابتٌ تحت.
#   · الاسمُ القديمُ يبقى مقبولًا في التوجيه، فالطلباتُ القديمةُ تُفتح.
# ===========================================================================
use strict;
use warnings;

my $FILE = "public/index.html";
open(my $in, "<:raw", $FILE) or die "تعذّر فتح $FILE: $!";
my $src = do { local $/; <$in> };
close $in;
my $before = length($src);

my @P;

# ── ١ · الحالة: أيامٌ ومرفقاتٌ وتوقيع ──────────────────────────────────
push @P, [
  q~function B1({go:e}){const{t,dispatch:n}=H(),[i,l]=z.useState({kind:"دائم"}),~,
  q~function B1({go:e}){const{t,dispatch:n}=H(),[i,l]=z.useState({kind:"دائم",days:[],atts:[]}),~,
];

# ── ٢ · التحقّق: الوقت أو الأيام أو كلاهما ────────────────────────────
push @P, [
  q~h=async()=>{var k;if(!i.from||!i.to)return a("يرجى تحديد وقت بداية ونهاية الدوام الجديد.");if(!i.startDate)~,
  q~h=async()=>{var k;const sq9hasT=!!(i.from&&i.to),sq9hasD=Array.isArray(i.days)&&i.days.length>0;if(!sq9hasT&&!sq9hasD)return a("حدّد الوقت الجديد أو أيام العمل الجديدة — أو كليهما.");if((i.from&&!i.to)||(i.to&&!i.from))return a("حدّد وقت البداية ووقت النهاية معًا.");if(!i.startDate)~,
];

# ── ٣ · الإقرار بالتوقيع، والحمولةُ بالأيام والمرفقات ─────────────────
push @P, [
  q~if(!((k=i.reason)!=null&&k.trim()))return a("يرجى كتابة سبب تغيير الوردية.");a(""),d(!0);const g={"الوردية الجديدة":`${i.from} → ${i.to}`,المدة:f(i.from,i.to),النوع:i.kind,"بداية التطبيق":i.startDate,...i.kind==="مؤقت"?{"نهاية التغيير":i.endDate}:{}};~,
  q~if(!((k=i.reason)!=null&&k.trim()))return a("يرجى كتابة سبب تغيير الوردية.");if(!i.sign)return a("أقرّ بصحة البيانات ووقّع النموذج باسمك.");a(""),d(!0);const sq9at=Array.isArray(i.atts)?i.atts:[];const sq9ttl=sq9hasT&&sq9hasD?`تغيير الوردية وأيام الدوام (${i.kind})`:sq9hasT?`تغيير الوردية (${i.kind})`:`تغيير أيام الدوام (${i.kind})`;const g={...sq9hasT?{"الوردية الجديدة":`${i.from} → ${i.to}`,المدة:f(i.from,i.to)}:{},...sq9hasD?{"أيام العمل الجديدة":i.days.join("، ")}:{},النوع:i.kind,"بداية التطبيق":i.startDate,...i.kind==="مؤقت"?{"نهاية التغيير":i.endDate}:{},...sq9at.length?{attachmentNames:sq9at.map(x9=>x9.name)}:{}};~,
];

# ── ٤ · الإرسال إلى الخادم ────────────────────────────────────────────
push @P, [
  q~rs9=await oe.createRequest({service:"تغيير وردية أو ساعات دوام",category:"attend",title:`تغيير وردية (${i.kind})`,desc:i.reason,priority:"عادية",extra:{...g,timeFrom:i.from,timeTo:i.to,startDate:i.startDate,...i.kind==="مؤقت"?{endDate:i.endDate}:{},subType:i.kind,reason:i.reason}})~,
  q~rs9=await oe.createRequest({service:"تغيير الوردية وجدول الدوام",category:"attend",title:sq9ttl,desc:i.reason,priority:"عادية",attachments:sq9at,extra:{...g,timeFrom:i.from||"",timeTo:i.to||"",days:sq9hasD?i.days:[],startDate:i.startDate,...i.kind==="مؤقت"?{endDate:i.endDate}:{},subType:i.kind,reason:i.reason}})~,
];

# ── ٥ · صفُّ الطلب في القائمة ─────────────────────────────────────────
push @P, [
  q~const p=zt({service:"تغيير وردية أو ساعات دوام",title:`تغيير وردية (${i.kind})`,desc:i.reason,extra:g});~,
  q~const p=zt({service:"تغيير الوردية وجدول الدوام",title:sq9ttl,desc:i.reason,extra:g});~,
];

# ── ٦ · عنوانُ الشاشة ─────────────────────────────────────────────────
push @P, [
  q~r.jsx(J,{title:"طلب تغيير وردية أو ساعات دوام",onBack:()=>e({name:"back"})})~,
  q~r.jsx(J,{title:"تغيير الوردية وجدول الدوام",onBack:()=>e({name:"back"})})~,
];

# ── ٧ · «الموقع» لا يظهر فارغًا ───────────────────────────────────────
push @P, [
  q~r.jsx(Je,{label:"الموقع",v:Tt.branch}),~,
  q~Tt.branch?r.jsx(Je,{label:"الموقع",v:Tt.branch}):null,~,
];

# ── ٨ · أيامُ العمل: سبعةُ أزرار ──────────────────────────────────────
push @P, [
  q~r.jsx(O,{label:"أيام العمل الجديدة",children:r.jsx("input",{style:F(t),placeholder:"مثال: الأحد – الخميس",onChange:c("days")})})~,
  q~r.jsx(O,{label:"أيام العمل الجديدة",children:r.jsx("div",{style:{display:"flex",flexWrap:"wrap",gap:7},children:["الأحد","الإثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"].map(d9=>{const on9=Array.isArray(i.days)&&i.days.indexOf(d9)>=0;return r.jsx("button",{onClick:()=>{const W9=["الأحد","الإثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];l(pv9=>{const cu9=Array.isArray(pv9.days)?pv9.days:[];return{...pv9,days:W9.filter(x9=>x9===d9?cu9.indexOf(x9)<0:cu9.indexOf(x9)>=0)}})},style:{flex:"1 1 70px",padding:"9px 4px",borderRadius:10,cursor:"pointer",fontFamily:te,fontWeight:700,fontSize:12.5,border:`1px solid ${on9?t.gold:t.border}`,background:on9?t.goldSoft:t.surfaceAlt,color:on9?t.gold:t.textSec},children:d9},d9)})})})~,
];

# ── ٩ · المرفقاتُ ثمّ التوقيعُ ثمّ زرٌّ ثابتٌ تحت ───────────────────────
my $tail_old = q~o&&r.jsxs("div",{style:{display:"flex",gap:8,alignItems:"center",padding:"10px 12px",borderRadius:11,background:"#FEE2E2",color:"#EF4444",fontSize:13,fontWeight:600,marginBottom:12},children:[r.jsx(ze,{size:16})," ",o]}),r.jsx(X,{kind:"primary",full:!0,icon:s?Le:Xn,onClick:h,disabled:s,children:"إرسال الطلب"})]})]})}~;

my $atts = q~r.jsxs(A,{style:{padding:16,marginBottom:14},children:[r.jsx("div",{style:{fontWeight:800,fontSize:13.5,color:t.text,marginBottom:8},children:"المرفقات"}),r.jsxs("label",{style:{display:"block",border:`1.5px dashed ${t.border}`,borderRadius:12,padding:16,textAlign:"center",cursor:"pointer"},children:[r.jsx("input",{type:"file",multiple:!0,accept:"image/*,application/pdf,.doc,.docx",style:{display:"none"},onChange:async ev9=>{const fl9=Array.from(ev9.target.files||[]);ev9.target.value="";const ac9=[];for(const fx9 of fl9){if(fx9.size>5242880){alert("«"+fx9.name+"» حجمه "+(fx9.size/1048576).toFixed(1)+" ميجابايت، والحدّ ٥ لكلّ ملف. صغّره أو صوّره بدقّةٍ أقلّ.");continue}const b9=await new Promise(rs0=>{const rd9=new FileReader;rd9.onload=()=>rs0(String(rd9.result||"").split(",")[1]||"");rd9.onerror=()=>rs0("");rd9.readAsDataURL(fx9)});b9&&ac9.push({name:fx9.name,size:fx9.size,base64:b9})}ac9.length&&l(pv9=>({...pv9,atts:[...(Array.isArray(pv9.atts)?pv9.atts:[]),...ac9]}))}}),r.jsx("div",{style:{fontSize:12.5,color:t.textSec},children:"اضغط لإرفاق مستند (اختياري)"})]}),(Array.isArray(i.atts)?i.atts:[]).map((ax9,ix9)=>r.jsxs("div",{style:{display:"flex",alignItems:"center",gap:8,marginTop:8,padding:"8px 10px",borderRadius:10,background:t.surfaceAlt,fontSize:12.5,color:t.text},children:[r.jsx("div",{style:{flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"},children:ax9.name}),r.jsx("button",{onClick:()=>l(pv9=>({...pv9,atts:(pv9.atts||[]).filter((q9,j9)=>j9!==ix9)})),style:{border:"none",background:"transparent",color:"#EF4444",cursor:"pointer",fontFamily:te,fontWeight:700,fontSize:12.5},children:"حذف"})]},ix9))]}),~;

my $sign = q~r.jsxs("div",{style:{padding:12,borderRadius:12,background:t.goldSoft,border:`1px solid ${t.brand}44`,marginBottom:14},children:[r.jsx("div",{style:{fontSize:12.5,fontWeight:800,color:t.text,marginBottom:7},children:"توقيع الموظف"}),r.jsx("div",{style:{background:"#fff",borderRadius:9,padding:"14px 10px 10px",textAlign:"center",marginBottom:7},children:r.jsx("div",{style:{display:"inline-block",fontFamily:te,fontWeight:800,fontSize:17,color:"#1A1A1A",borderBottom:"1px solid #9A9A9A",padding:"0 14px 4px"},children:N.name||"—"})}),r.jsx("div",{style:{fontSize:11,color:t.textMut,textAlign:"center",marginBottom:9,lineHeight:1.8},children:"اسمُك كما هو في النظام هو توقيعُك على هذا النموذج."}),Lv9chk(t,"أقرّ بصحة البيانات وأوقّع النموذج باسمي",!!i.sign,()=>l(pv9=>({...pv9,sign:!pv9.sign})))]}),~;

my $btn = q~r.jsx("div",{style:{position:"sticky",bottom:0,zIndex:5,background:t.bg,paddingTop:10,paddingBottom:12,marginTop:2},children:r.jsx(X,{kind:"primary",full:!0,icon:s?Le:Xn,onClick:h,disabled:s,children:"إرسال الطلب"})})~;

push @P, [
  $tail_old,
  $atts . $sign . q~o&&r.jsxs("div",{style:{display:"flex",gap:8,alignItems:"center",padding:"10px 12px",borderRadius:11,background:"#FEE2E2",color:"#EF4444",fontSize:13,fontWeight:600,marginBottom:12},children:[r.jsx(ze,{size:16})," ",o]}),~ . $btn . q~]})]})}~,
];

# ── ١٠ · التوجيه: الاسمُ الجديدُ والقديمان ────────────────────────────
push @P, [
  q~if(e==="تغيير وردية أو ساعات دوام")return r.jsx(B1,{go:t});~,
  q~if(e==="تغيير الوردية وجدول الدوام"||e==="تغيير وردية أو ساعات دوام"||e==="تغيير جدول العمل")return r.jsx(B1,{go:t});~,
];

# ── ١١ · قائمةُ الخدمات: خدمةٌ واحدةٌ بدل اثنتين ──────────────────────
push @P, [
  q~"عمل إضافي","تغيير وردية أو ساعات دوام","تغيير جدول العمل"]~,
  q~"عمل إضافي","تغيير الوردية وجدول الدوام"]~,
];

# ── ١٢ · بطاقاتُ مركز الحضور ──────────────────────────────────────────
push @P, [
  q~["تغيير وردية أو ساعات دوام","تغيير الوردية",so],["تغيير جدول العمل","تعديل أيام العمل",Ve]~,
  q~["تغيير الوردية وجدول الدوام","الوقت أو الأيام أو كليهما",so]~,
];

# ── التطبيق: كلُّ مرساةٍ مرّةً واحدةً بالضبط ───────────────────────────
my $i = 0;
for my $p (@P) {
  $i++;
  my ($old, $new) = @$p;
  my $count = 0;
  my $pos = 0;
  while (($pos = index($src, $old, $pos)) >= 0) { $count++; $pos += length($old); }
  if ($count != 1) {
    die "✗ الرقعة $i: المرساةُ وُجدت $count مرّة (المطلوب ١). لم يُكتب شيء.\n";
  }
  substr($src, index($src, $old), length($old)) = $new;
  print "✓ رقعة $i\n";
}

open(my $out, ">:raw", $FILE) or die "تعذّر الكتابة: $!";
print $out $src;
close $out;
printf "تمّ: %d رقعة · الحجم %d ← %d بايت\n", scalar(@P), $before, length($src);
