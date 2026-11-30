# VidTurbo Downloader Backend

خدمة Node.js/Express قابلة للنشر على Render أو Railway عبر Docker. تستخدم `yt-dlp` لاستخراج البيانات والجودات التي يكشفها المصدر فعليًا، وتستخدم FFmpeg لدمج الصوت والصورة أو إخراج MP3 عند اختيار الصوت.

## المسارات

`GET /api/health` لفحص الخدمة.

`POST /api/info` مع JSON مثل `{\"url\":\"https://...\"}` لقراءة العنوان والصورة والمدة والجودات الفعلية.

`POST /api/download` مع JSON مثل `{\"url\":\"https://...\",\"quality\":\"720\"}` لتنزيل الجودة المطلوبة. القيم المتاحة: `best`, `1080`, `720`, `480`, `360`, `audio`.

## التشغيل المحلي عبر Docker

```bash
docker build -t vidturbo-backend .
docker run --rm -p 10000:10000 --env FRONTEND_ORIGIN=http://localhost:4179 vidturbo-backend
```

## النشر على Render أو Railway

اربط مستودع GitHub بخدمة Web Service أو Service، واجعل Dockerfile الموجود في جذر المجلد هو ملف البناء. يثبت Docker تلقائيًا Node.js وFFmpeg وyt-dlp. اضبط `FRONTEND_ORIGIN` على `https://lodo.free.je`، ثم غيّر الواجهة لتستخدم رابط الخدمة بدل `api.php`.

مثال عنوان الخدمة:

```text
https://vidturbo-api.onrender.com
```

يجب أن يستمع الخادم على `0.0.0.0` وعلى `process.env.PORT`، وهذا مطبق في `server.js`.

## ربط الواجهة

استدعاء المعلومات:

```js
const API = 'https://vidturbo-api.onrender.com';
const info = await fetch(`${API}/api/info`, {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({url})
}).then(r => r.json());
```

التنزيل:

```js
const response = await fetch(`${API}/api/download`, {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({url, quality: '720'})
});
const blob = await response.blob();
```

## القيود

الخدمة لا تستخدم Cookies أو حسابات، ولا تصل إلى المحتوى الخاص، ولا تتجاوز DRM أو حماية الدخول أو حظر IP. استخدمها للمحتوى الذي تملكه أو لديك إذن بتنزيله، وراجع شروط المنصة وحقوق صاحب المحتوى قبل جعلها عامة. قد تتغير المنصات أو تتوقف بعض الروابط عند تحديثها، وقد تفرض الخطة المجانية حدودًا على CPU والذاكرة والوقت والخروج الشبكي.

الملفات مؤقتة وتُحذف بعد إرسالها أو عند الفشل. قبل النشر العام أضف مصادقة أو مفتاح API، وخفّض `MAX_DOWNLOAD_MB` و`MAX_DURATION_SECONDS` إذا كانت الموارد محدودة. لا تضع أسرارًا في الواجهة أو GitHub.
