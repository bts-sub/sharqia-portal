#!/usr/bin/perl
# ===========================================================================
# patch-custody-pick.pl — منتقي العهدة لخدماتِ العهدةِ القائمة.
#
# ⚠️ السبب: كتلةُ حقول العهد في النموذج معلَّقةٌ على `V = e === "عهدة جديدة"`
#    وحدَها، فخدماتُ «إرجاع عهدة» و«بلاغ فقدان عهدة» و«صيانة عهدة»
#    و«استبدال عهدة» تُرسَل بلا أيِّ حقلٍ يقول ما العهدةُ المقصودة. وأودو
#    كان يُنشئ عهدةً جديدةً لكلِّ طلبٍ في الباب — فمن أرجع عهدتَه زادت
#    عهدُه واحدة، ومن أبلغ عن فقدانها صار عليه اثنتان.
#
#   · قائمةُ اختيارٍ من عهده المستلَمة (window.Sq9cust من sq-custody.js).
#   · ولا يُرسَل الطلبُ بلا اختيار: أودو يمتنع ويقول السبب، والمنعُ هنا
#     أسبق فلا يُرفع طلبٌ لا يُنفَّذ.
#
# ⚠️ و«عهدة جديدة» و«جهاز كمبيوتر» على حالهما: كلتاهما تفتح عهدةً جديدة.
# ===========================================================================
use strict;
use warnings;

my $FILE = "public/index.html";
open(my $in, "<:raw", $FILE) or die "تعذّر فتح $FILE: $!";
my $src = do { local $/; <$in> };
close $in;
my $before = length($src);

my @P;

# ── ١ · منتقي العهدة قبل كتلة «عهدة جديدة» ────────────────────────────
push @P, [
  q~,V&&r.jsxs(r.Fragment,{children:[r.jsx(O,{label:"نوع العهدة *"~,
  q~,(c==="custody"&&/إرجاع|فقدان|صيانة|استبدال/.test(e))&&r.jsxs(r.Fragment,{children:[r.jsx(O,{label:"العهدة المعنيّة *",children:r.jsxs("select",{style:F(l),value:p.custodyId||"",onChange:U("custodyId"),children:[r.jsx("option",{value:"",children:"— اختر من عهدك الحالية —"}),(((typeof window<"u"&&window.Sq9cust)||[]).map(cu9=>r.jsx("option",{value:cu9.id,children:(cu9.name||"عهدة")+(cu9.serial?" · "+cu9.serial:"")},cu9.id)))]})}),((typeof window<"u"&&window.Sq9cust)||[]).length===0?r.jsx("div",{style:{fontFamily:te,fontSize:12.5,color:l.textSec,marginTop:-6,marginBottom:10},children:"لا توجد عهدٌ مستلَمةٌ باسمك الآن — راجع الموارد البشرية."}):null]}),V&&r.jsxs(r.Fragment,{children:[r.jsx(O,{label:"نوع العهدة *"~,
];

# ── ٢ · التحقّق قبل الإرسال ───────────────────────────────────────────
push @P, [
  q~const E9=[],u9=m9=>{E9.push(m9)};~,
  q~const E9=[],u9=m9=>{E9.push(m9)};if(c==="custody"&&/إرجاع|فقدان|صيانة|استبدال/.test(e)&&!p.custodyId)u9("اختر العهدة المعنيّة من عهدك الحالية.");~,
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
