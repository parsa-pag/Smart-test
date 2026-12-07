# Smart Test Sheet — Cloudflare Worker, D1 Shared Accounts & E2EE Sync

سرویس Cloudflare Worker هم توکن نوشتن تالار رقابت گیت‌هاب (`GITHUB_SYNC_TOKEN`) و هم API حساب‌های مشترک، مدیریت دستگاه‌ها، پنل مدیر اصلی (`parsa_pag`) و همگام‌سازی سرتاسر رمزنگاری‌شده (**E2EE**) را با دیتابیس **D1 (`smart-test-shared-data`)** روی Edge اجرا می‌کند.

## ویژگی‌های امنیتی
- رمزنگاری کامل داده‌های کاربر روی دستگاه (**Client-Side E2EE** با `AES-256-GCM` و کلید اختصاصی `DEK` + `PBKDF2-SHA256`) — سرور هیچ‌گاه کلید رمزگشایی یا متن خام یادداشت‌ها، آزمون‌ها و کارنامه‌ها را نمی‌بیند.
- نگهداری توکن نشست در **Android Keystore (`AES/GCM/NoPadding`)** روی اندروید و کلیدهای غیرقابل‌استخراج WebCrypto در **IndexedDB** روی iOS/PWA.
- کنترل هم‌زمانی اتمی با `baseRevision` (`409 REVISION_CONFLICT` + پشتیبان خودکار `backup_pre_merge`) برای جلوگیری از پاک‌شدن داده هنگام ویرایش هم‌زمان روی موبایل و آیفون.
- محدودیت دامنه مبدا (CORS Allowlist)، محدودیت نرخ درخواست (Rate Limiting)، و ایزوله‌سازی نقش مدیر اصلی فقط برای نام کاربری `parsa_pag`.

## راه‌اندازی و انتشار (Cloudflare CLI / Wrangler)

> **نکته مهم:** فایل `backend/cloudflare-worker/migrations/0001_shared_accounts.sql` کاملاً غیرمخرب (`CREATE TABLE IF NOT EXISTS`) طراحی شده است و `d1_schema.js` در زمان اجرا ستون‌های مورد نیاز را با `ALTER TABLE` به جداول موجود (`accounts`, `devices`, `device_pair_codes`, `sync_documents`, `sync_events`) اضافه می‌کند.

### ۱. بررسی D1 Database و اجرای Migration غیرمخرب
```bash
cd backend/cloudflare-worker
npx wrangler login
npx wrangler d1 list
npx wrangler d1 migrations apply smart-test-shared-data --remote
```
*(اگر `database_id` در `wrangler.toml` را مشخص می‌کنید، پیش از دیپلوی با شناسه واقعی D1 از خروجی `npx wrangler d1 list` جایگزین کنید.)*

### ۲. تنظیم Secrets روی Cloudflare Worker
```bash
npx wrangler secret put GITHUB_SYNC_TOKEN      # توکن Fine-grained فقط با دسترسی Contents: Read & Write روی parsa-pag/Smart-test
npx wrangler secret put AUTH_SERVER_PEPPER     # رشته تصادفی بلند (حداقل ۳۲ کاراکتر) برای هش تاییدیه رمز عبور
npx wrangler secret put ADMIN_BOOTSTRAP_SECRET # رمز یک‌بارمصرف برای فعال‌سازی حساب مدیر اصلی (parsa_pag)
```

### ۳. انتشار Worker
```bash
npx wrangler deploy
```

### ۴. فعال‌سازی یک‌باره حساب مدیر (`parsa_pag`)
1. در اپ اندروید یا PWA وارد بخش **«حساب کاربری و همگام‌سازی ابری» → «راه‌اندازی مدیر (parsa_pag)»** شوید.
2. کد `ADMIN_BOOTSTRAP_SECRET` و رمز عبور اولیه دلخواه را وارد کنید.
3. پس از ورود اول، سامانه از شما می‌خواهد رمز جدید دائمی تعیین کنید (`mustChangePassword`).

### ۵. ساخت و انتشار iOS-Compatible PWA روی Cloudflare Pages
```bash
node scripts/sync-pwa.mjs
npx wrangler pages deploy pwa --project-name=smart-test-sheet
```
در صورتی که نام پروژه Pages متفاوت است، دامنه جدید را به `ALLOWED_ORIGINS` در `wrangler.toml` اضافه کنید و Worker را مجدداً Deploy کنید.
