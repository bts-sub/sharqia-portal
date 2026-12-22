#!/usr/bin/perl
# ===========================================================================
# patch-custody-asset.pl — منتقي الأصل لعهدةٍ جديدة.
#
# ⚠️ السبب: «عهدة جديدة» كانت تُرسَل بنوعٍ مكتوبٍ نصًّا («لابتوب»، «جوال»)،
#    فيُنشئ أودو صنفَ عهدةٍ بهذا الاسم ويفتح عليه عهدة. فلا يُعرف أيُّ جهازٍ
#    بعينه في يد الموظف، ولا تظهر العهدةُ على بطاقة الأصل، ولا تعرف الصيانةُ
#    ما الجهازُ الذي تُصلحه — وجدولُ الأصناف يمتلئ بأسماءٍ مكرّرة.
#
#   · قائمةُ الأصول الشاغرة (window.Sq9assets من sq-custody.js).
#   · ولا يُرسَل الطلبُ بلا اختيارٍ ما دامت القائمةُ غيرَ فارغة.
#
# ⚠️ والمنتقي يختفي إن كانت القائمةُ فارغة: قاعدةٌ بلا جسر أصولٍ، أو لا
#    أصولَ شاغرةً الآن. فيمشي النموذجُ بسلوكه القديم ولا يُحبَس أحدٌ عن
#    طلب عهدة.
#
# ⚠️ ويُعاد الفحصُ في أودو عند الاعتماد: القائمةُ تُجلَب مرّةً عند الإقلاع،
#    فقد يُشغَل الأصلُ بين فتح النموذج وإرساله.
# ===========================================================================
use strict;
use warnings;

my $FILE = "public/index.html";
open(my $in, "<:raw", $FILE) or die "تعذّر فتح $FILE: $!";
my $src = do { local $/; <$in> };
close $in;
my $before = length($src);

my $LIST = '((typeof window<"u"&&window.Sq9assets)||[])';

my $PICKER = join('',
  '(', $LIST, '.length>0?r.jsxs(r.Fragment,{children:[',
    'r.jsx(O,{label:"الأصل المطلوب *",children:r.jsxs("select",{',
      'style:F(l),value:p.equipmentId||"",onChange:U("equipmentId"),children:[',
      'r.jsx("option",{value:"",children:"— اختر الأصل —"}),',
      '(', $LIST, '.map(as9=>r.jsx("option",{value:as9.id,children:',
        '(as9.name||"أصل")+(as9.code?" · "+as9.code:"")',
        '+(as9.location?" — "+as9.location:"")},as9.id)))',
    ']})}),',
    'r.jsx("div",{style:{fontFamily:te,fontSize:12.5,color:l.textSec,',
      'marginTop:-6,marginBottom:10},',
      'children:"الأصولُ الشاغرةُ وحدَها تظهر هنا — ما في عهدةِ غيرك لا يظهر."})',
  ']}):null),');

my @P;

# ── ١ · منتقي الأصل في صدر كتلة «عهدة جديدة» ──────────────────────────
push @P, [
  q~V&&r.jsxs(r.Fragment,{children:[r.jsx(O,{label:"نوع العهدة *"~,
  q~V&&r.jsxs(r.Fragment,{children:[~ . $PICKER . q~r.jsx(O,{label:"نوع العهدة *"~,
];

# ── ٢ · لا إرسالَ بلا أصلٍ ما دامت القائمةُ غيرَ فارغة ──────────────────
push @P, [
  q~u9("اختر العهدة المعنيّة من عهدك الحالية.");~,
  q~u9("اختر العهدة المعنيّة من عهدك الحالية.");if(c==="custody"&&V&&~
    . $LIST . q~.length>0&&!p.equipmentId)u9("اختر الأصل المطلوب من قائمة الأصول الشاغرة.");~,
];

my $i = 0;
for my $p (@P) {
  $i++;
  my ($old, $new) = @$p;
  my $count = 0;
  my $pos = 0;
  while (($pos = index($src, $old, $pos)) >= 0) { $count++; $pos += length($old); }
  if ($count != 1) { die "✗ الرقعة $i: المرساةُ وُجدت $count مرّة (المطلوب ١). لم يُكتب شيء.\n"; }
  substr($src, index($src, $old), length($old)) = $new;
  print "✓ رقعة $i\n";
}

open(my $out, ">:raw", $FILE) or die "تعذّر الكتابة: $!";
print $out $src;
close $out;
printf "تمّ: %d رقعة · الحجم %d ← %d بايت\n", scalar(@P), $before, length($src);
