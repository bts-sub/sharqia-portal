#!/bin/bash
# ===========================================================================
# deploy-zero.sh — نشرُ البوابة بلا انقطاع.
#
# كان كلُّ نشرٍ يعني `docker compose up -d portal`: الحاويةُ تُقتل وتُعاد،
# فيقع نحوُ ثانيتين يردّ فيهما nginx 502 لمن كان يفتح التطبيق أو يرفع
# طلبًا — وقِيس ذلك فعلًا في نشرتين.
#
# فصار النشرُ على حاويتين: مؤقّتةٌ بالصورة الجديدة تستقبل الزوّار بينما
# تُعاد بناءُ حاوية compose، ثمّ يرجعون إليها وتُحذف المؤقّتة. والتحويلُ
# بإعادة تحميل nginx (reload) لا بإيقافه: الطلباتُ الجارية تُكمَل.
#
# ⚠️ ولا يُترك compose خارج الملكيّة: الحاويةُ الأصليّة تبقى هي المالكة،
#    فلا يتعثّر من ينشر بـ`docker compose up -d portal` بعدنا.
# ⚠️ والكتابةُ إلى ملفّات data ذرّيّة (ملفٌّ مؤقّت ثمّ rename)، فتداخلُ
#    ثوانٍ بين الحاويتين لا يُتلف ملفًّا.
# ⚠️ وخزنُ الإقلاع في الذاكرة لا في القرص: فلا يُحوَّل الزوّارُ إلى
#    المؤقّتة قبل أن تُسخَّن، وإلّا استقبلتهم بإقلاعٍ باردٍ بطيء.
# ⚠️ وأيُّ خطأٍ في nginx يُرجع النسخةَ الاحتياطية فورًا: الفحصُ قبل
#    الـreload، والروابطُ الثلاثة بعده — ولو سقط أحدُها رجعنا في ثانية.
# ===========================================================================
set -u
FORCE=${FORCE:-}                    # FORCE=1 يُعيد إنشاء الحاوية ولو لم تتغيّر الصورة

CONF=/etc/nginx/sites-available/hr.sharqiaa-tech.net
APP=https://hr.sharqiaa-tech.net
TMP_PORT=4010                      # 4002 صار للتصنيع، و4001 لنسخة الفحص
LIVE_PORT=4000
NAME=sharqia-portal-next
REPO=/root/sharqia-portal
BAK="$CONF.bak-$(date +%Y%m%d-%H%M%S)"

say() { printf '%s\n' "$*"; }
code() { curl -sk -o /dev/null -w '%{http_code}' --max-time 6 "$1"; }
chk() {
  local bad=0
  for u in /pos /sales /api/sales/health /api/health; do
    local c; c=$(code "$APP$u")
    printf '   %-20s %s\n' "$u" "$c"
    [ "$c" = "200" ] || bad=1
  done
  return $bad
}
restore() {
  say "⟲ إرجاعُ nginx من النسخة الاحتياطية"
  cp -f "$BAK" "$CONF" && nginx -t >/dev/null 2>&1 && nginx -s reload
  sleep 1; chk
}
flip() {                            # flip <port>
  sed -i "s|proxy_pass http://127.0.0.1:[0-9]*;|proxy_pass http://127.0.0.1:$1;|g" "$CONF"
  if ! nginx -t >/dev/null 2>&1; then
    say "✗ nginx -t رفض الملفّ — لا إعادةَ تحميل"; restore; return 1
  fi
  nginx -s reload || { say "✗ تعذّرت إعادةُ التحميل"; restore; return 1; }
  say "↪ الزوّارُ على المنفذ $1"
  sleep 1
  if ! chk; then say "✗ رابطٌ سقط بعد التحويل"; restore; return 1; fi
  return 0
}
wait_ok() {                         # wait_ok <port>
  for i in $(seq 1 60); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:$1/api/health)" = "200" ] \
      && { say "✓ المنفذ $1 جاهزٌ بعد ${i}ث"; return 0; }
    sleep 1
  done
  say "✗ المنفذ $1 لم يجهز"; return 1
}
wait_warm() {                       # wait_warm <container> — تسخينُ الخزن
  for i in $(seq 1 90); do
    local n; n=$(docker logs --since 3m "$1" 2>&1 | grep -c "تسخينُ إقلاع")
    [ "$n" -ge 3 ] && { say "🔥 سُخِّن $n إقلاعًا بعد ${i}ث"; return 0; }
    sleep 1
  done
  say "… التسخينُ لم يكتمل — نُكمل (لا يمنع النشر)"; return 0
}

say "══ قبل النشر ══"; chk || { say "✗ النظامُ غيرُ سليمٍ قبل البدء — توقّف"; exit 1; }
cp -f "$CONF" "$BAK" && say "✓ نسخةٌ احتياطية: $BAK"

say "١) حاويةٌ مؤقّتة على $TMP_PORT بالصورة الحالية"
docker rm -f "$NAME" >/dev/null 2>&1
docker run -d --name "$NAME" --restart no -p "127.0.0.1:$TMP_PORT:4000" \
  --env-file "$REPO/.env" \
  -e NODE_OPTIONS="--max-old-space-size=256" \
  -v "$REPO/data:/app/data" \
  -v "$REPO/public:/app/public:ro" \
  --memory 320m \
  sharqia-portal-portal:latest >/dev/null || { say "✗ تعذّر تشغيلُ المؤقّتة"; exit 1; }
wait_ok "$TMP_PORT" || { docker rm -f "$NAME" >/dev/null; exit 1; }
wait_warm "$NAME"

say "٢) تحويلُ الزوّار إلى المؤقّتة"
flip "$TMP_PORT" || { docker rm -f "$NAME" >/dev/null; exit 1; }

say "٣) إعادةُ بناء حاوية compose على $LIVE_PORT"
(cd "$REPO" && docker compose up -d ${FORCE:+--force-recreate} portal >/dev/null 2>&1)
if ! wait_ok "$LIVE_PORT"; then
  say "✗ الأصليّة لم تجهز — الزوّارُ باقون على المؤقّتة (لا انقطاع)"; exit 1
fi
wait_warm sharqia-portal

say "٤) إرجاعُ الزوّار إلى الأصليّة"
flip "$LIVE_PORT" || exit 1

say "٥) حذفُ المؤقّتة"
docker rm -f "$NAME" >/dev/null

say "══ بعد النشر ══"; chk
curl -sk "$APP/api/health"; echo
