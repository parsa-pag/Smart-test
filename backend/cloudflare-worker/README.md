# Smart Test Sheet — Secure Sync Proxy (Cloudflare Worker)

این سرویس سبک توکن شخصی گیت‌هاب (`GITHUB_SYNC_TOKEN`) را **فقط روی سرور** نگه می‌دارد تا هیچ توکنی داخل فایل APK قرار نگیرد.

## امکانات امنیتی
- عدم وجود هرگونه توکن گیت‌هاب داخل فایل APK
- احراز مالکیت پروفایل هر کاربر با کلید دستگاه (`X-User-Key` -> هش `ownerHash`) تا هیچ کاربری نتواند پروفایل کاربر دیگر را تغییر دهد
- اعتبارسنجی کامل ساختار JSON، محدودیت حجم (۹۶ کیلوبایت) و حذف فیلدهای خصوصی غیرضروری
- محدودیت نرخ درخواست (Rate Limiting) بر اساس IP و شناسه کاربر
- مدیریت خودکار SHA و تلاش مجدد ایمن در تداخل هم‌زمان (409 Conflict)

## مراحل راه‌اندازی (۳ دقیقه)
```bash
cd backend/cloudflare-worker
npx wrangler login
npx wrangler secret put GITHUB_SYNC_TOKEN   # توکن Fine-grained فقط با دسترسی Contents: Read & Write روی parsa-pag/Smart-test
npx wrangler deploy
```

سپس آدرس HTTPS خروجی (مثلاً `https://smart-test-sync-proxy.<your-subdomain>.workers.dev`) را به عنوان Secret/Variable با نام **`SYNC_BACKEND_URL`** در:
1. تنظیمات مخزن گیت‌هاب (`Settings → Secrets and variables → Actions`)
2. و پنل Secrets در AI Studio

قرار دهید تا نسخه‌های Release کاملاً بدون توکن داخلی کار کنند.
