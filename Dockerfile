# صورة إنتاج خفيفة لبوابة موظفي بيت العباءة الشرقية
FROM node:20-alpine

WORKDIR /app

# تثبيت التبعيات أولاً (استغلال طبقات الكاش)
#   npm ci مع package-lock: كل بناء مطابق للسابق بالضبط. npm install وحده
#   كان يتجاهل القفل فيجلب إصدارات أحدث بصمت — بناءان من نفس الكوميت قد
#   يختلفان، فيصعب تفسير عطل يظهر بعد النشر.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# نسخ الكود
COPY . .

# ⚠️ حارسُ التصليحات يجري أثناء البناء، لا بعد النشر.
#   تصليحاتُ ٣.١٢٤–٣.١٢٦ ضاعت كلُّها لأنّ ملفًّا متعقَّبًا أُعيد إلى نسخةٍ
#   أقدم — ولم يشتكِ شيءٌ، وبقي رقمُ النسخة يقول إنّها موجودة. فمن اليوم:
#   صورةٌ لا تحمل التصليحاتِ لا تُبنى أصلًا.
RUN node tools/regression.mjs && node tools/eos-check.mjs

# مجلد البيانات (users/requests/notifs) يجب أن يكون volume دائمًا
RUN mkdir -p /app/data && chown -R node:node /app
USER node

ENV NODE_ENV=production
EXPOSE 4000

CMD ["node", "src/server.js"]
