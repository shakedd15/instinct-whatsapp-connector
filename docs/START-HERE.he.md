# Instinct Inbox — מדריך הקמה שלב אחר שלב

תצטרכי חשבון GitHub אישי, פרויקטים בתוכניות Free של Supabase ו־Render, ‏Node.js 24 ואת חשבון WhatsApp שאת רוצה לצמד. את ההעלאה והחיבור לשירותים תבצעי בעצמך. העתיקי סודות ישירות ממנהל הסיסמאות לטפסים המתאימים ושמרי אותם מחוץ לצ'אט ולמאגר.

לפני ההקמה אפשר לקרוא את [תוצאות האימות ומגבלות הגרסה](VALIDATION.he.md).

## 1. בדקי את התיקייה ואת גרסת Node

```sh
cd ~/Documents/personal/dev/instinct-inbox
pwd
node --version
npm --version
```

ודאי שנתיב התיקייה נכון ושגרסת Node מתחילה ב־`v24.`. אפשר לנסות קודם את [ההדגמה המקומית](../README.md), שמשתמשת בשיחות לדוגמה.

## 2. התקיני את מתאם WhatsApp ובני את הפרויקט

לחיבור לחשבון אמיתי נדרשות Baileys ו־QRCode. התקיני אותן מהמחשב שלך בשלב הזה; הפקודה מעדכנת את `package.json` ואת `package-lock.json`. בדיקת הצימוד עם החשבון האמיתי תתבצע בשלב 7, לאחר הגדרת השירותים.

הפקודות משאירות עותק של התלויות וקובץ הנעילה הקודמים בתיקייה זמנית, ומאפשרות ל־npm ליצור קובץ נעילה נקי עם ערכי שלמות גם לחבילות Linux של GitHub Actions ו־Render.

```sh
cd ~/Documents/personal/dev/instinct-inbox
dependency_backup=$(mktemp -d)
if [ -d node_modules ]; then mv node_modules "$dependency_backup/"; fi
mv package-lock.json "$dependency_backup/"
npm run enable:whatsapp
npm ci
node -e 'const linux=require("./package-lock.json").packages["node_modules/@esbuild/linux-x64"]; if (!linux?.integrity) throw new Error("Linux esbuild is missing from the lockfile"); console.log("Linux esbuild:", linux.version);'
npm run check
npm run test:e2e
```

המשיכי אחרי שכל הפקודות הצליחו. ודאי ששני הקבצים המעודכנים `package.json` ו־`package-lock.json` ייכללו בהעלאה.

## 3. העלי את הקוד ל־GitHub בחשבון האישי שלך

צרי מאגר פרטי וריק בשם `instinct-inbox` כשהחשבון `shakedd15` מסומן כבעלים. הפקודות משתמשות במפתח SSH שמוגדר בחשבונך.

```sh
cd ~/Documents/personal/dev/instinct-inbox
git init -b main
git add -- .dockerignore .env.example .github .gitignore Dockerfile README.md docs migrations package.json package-lock.json render.yaml scripts src tests tsconfig.json
git diff --cached --name-only
```

בדקי ברשימה שרק קובצי הפרויקט מיועדים להעלאה. קובץ `.env.example` מכיל שדות ריקים ומיועד להעלאה. השאירי מחוץ למאגר את `.env`, קובצי שיחות שייצאת, גיבויים, סיסמאות ומפתחות.

```sh
git commit -m "Initial Instinct Inbox project"
git remote add origin git@github.com:shakedd15/instinct-inbox.git
git push -u origin main
```

בדיקות ה־CI יתחילו כבר ב־push הראשון. ייתכן שמשימת הפריסה תיכשל עד שיוגדרו הסודות והשרת. בסוף ההקמה אפשר להריץ את ה־workflow מחדש דרך לשונית Actions.

## 4. הכיני את Supabase

1. צרי פרויקט Supabase בתוכנית Free והגדירי סיסמה ייחודית למסד.
2. ב־**Connect** בחרי **Session pooler** בפורט `5432`. החיבור הזה משתמש ב־IPv4 ומתאים לשרת Render ול־GitHub Actions. השתמשי ב־PostgreSQL URI המלא שקיבלת. אם הסיסמה כוללת תווים מיוחדים, המירי אותם ל־URL encoding בערך הסיסמה בלבד.
3. צרי ב־**Storage** bucket פרטי בשם `inbox-media`. השאירי את האפשרות Public כבויה.
4. שמרי את כתובת הפרויקט, את מפתח השרת של Supabase ואת מחרוזת החיבור במנהל הסיסמאות שלך. השתמשי במפתח `Secret` או, בפרויקט שמציג רק מפתחות Legacy, במפתח `service_role`.
5. אם החיבור דורש CA ייעודי, קחי את אישור ה־PEM של הפרויקט והמירי אותו ל־base64 בשורה אחת. הפקודה הזו קוראת קובץ אישור מקומי.

   ```sh
   node --input-type=module -e 'import { readFileSync } from "node:fs"; console.log(readFileSync(process.argv[1]).toString("base64"));' ./supabase-ca.pem
   ```

ה־workflow יקים את הטבלאות מהמיגרציות שבתיקייה `migrations`. לאחר החלת מיגרציה משאירים את הקובץ שלה כפי שהוא ומוסיפים קובץ ממוספר חדש לכל שינוי.

## 5. הכיני את Render

צרי **Web Service** בתוכנית **Free** וחברי בעצמך את המאגר הפרטי ל־Render. בחרי בענף `main` ובסביבת `Node`. הקובץ `render.yaml` מתעד את ההגדרות הבאות, שאפשר להזין ידנית.

| הגדרה | ערך |
| --- | --- |
| Build Command | `npm ci --include=dev && npm run build` |
| Start Command | `npm start` |
| Health Check Path | `/healthz` |
| Auto-Deploy | Off |

`--include=dev` מאפשר להתקין את כלי הבנייה כאשר `NODE_ENV=production`. Render מקצה את `PORT` בעצמו.

צרי שני ערכים אקראיים חדשים עבור השרת, ושמרי עותק מאובטח של מפתח ההצפנה.

```sh
node --input-type=module -e 'import { randomBytes } from "node:crypto"; console.log("APP_ENCRYPTION_KEY=" + randomBytes(32).toString("base64")); console.log("SESSION_SECRET=" + randomBytes(32).toString("hex"));'
```

ב־**Environment** של השירות הוסיפי את הערכים הבאים. העתיקי סודות ישירות ממנהל הסיסמאות לטופס של Render.

| משתנה | מה להזין |
| --- | --- |
| `NODE_VERSION` | `24` |
| `NODE_ENV` | `production` |
| `APP_MODE` | `live` |
| `APP_ORIGIN` | הכתובת הציבורית של השירות, עם `https://` וללא נתיב |
| `APP_ENCRYPTION_KEY` | מפתח ה־base64 בן 32 הבתים שיצרת |
| `SESSION_SECRET` | ערך אקראי באורך 32 תווים לפחות |
| `DATABASE_URL` | כתובת ה־Session pooler של Supabase |
| `DATABASE_CA_BASE64` | אישור CA מקודד, אם החיבור דורש אותו |
| `SUPABASE_URL` | כתובת פרויקט Supabase, עם `https://` |
| `SUPABASE_SECRET_KEY` | מפתח השרת של Supabase |
| `SUPABASE_STORAGE_BUCKET` | `inbox-media` |
| `INITIAL_OWNER_USERNAME` | שם החשבון המנהל שבחרת |
| `INITIAL_OWNER_PASSWORD` | סיסמה חזקה וייחודית ליצירת החשבון הראשוני |
| `INITIAL_OWNER_TOTP_SECRET` | סוד TOTP לקישור החשבון המנהל, לפי ההוראות בהמשך |
| `ALLOW_OWNER_WITHOUT_TOTP` | `false` |
| `ENABLE_WHATSAPP` | `true` אחרי שהתקנת את התלויות והעלית את קובץ הנעילה |

הריצי את הפקודה הבאה ליצירת סוד ה־TOTP הראשוני.

```sh
node --input-type=module -e 'import { randomBytes } from "node:crypto"; const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; console.log([...randomBytes(32)].map((value) => letters[value & 31]).join(""));'
```

הזיני אותו ב־`INITIAL_OWNER_TOTP_SECRET` והוסיפי לחשבון באפליקציית האימות שלך עם אלגוריתם SHA-1 וקוד של 6 ספרות המתחלף כל 30 שניות. שמרי את הסוד במקום מאובטח. אחרי שהמיגרציות יחולו בשלב הבא, השרת ייצור את החשבון המנהל באתחול הראשון מול מסד ריק. אם Render מנסה לבצע פריסה ראשונה לפני החלת המיגרציות, השלימי את שלב 6 ובדקי את הפריסה ש־GitHub Actions יזם.

פתחי את **Settings → Deploy Hook** של השירות והעתיקי את הקישור המלא, כולל `key`. התייחסי אליו כסוד.

## 6. הגדירי את הסודות והפעילי את GitHub Actions

במאגר בחרי **Settings → Environments → New environment** וצרי סביבה בשם `production`. הוסיפי לה את שני הסודות הבאים תחת **Environment secrets**.

| סוד | ערך |
| --- | --- |
| `DATABASE_URL` | חיבור ה־Session pooler של Supabase עם הרשאה להחלת מיגרציות |
| `RENDER_DEPLOY_HOOK` | הקישור המלא מ־Render |

אם השתמשת ב־CA ייעודי, הוסיפי גם את `DATABASE_CA_BASE64` כ־Environment secret. אפשר להוסיף משתנה `RENDER_SERVICE_URL` תחת **Environment variables** עם כתובת ה־HTTPS הציבורית של השירות. הוא מפעיל בדיקת נגישות ל־`/healthz` אחרי הבקשה לפריסה.

אם **Environments** אינו זמין בתוכנית GitHub שלך, הגדירי את אותם ערכים תחת **Settings → Secrets and variables → Actions** כ־Repository secrets ו־Repository variable. אם GitHub גם חוסם הרצה עם סביבה בפרויקט פרטי, הסירי את השורה `environment: production` מתוך משימת `deploy` בקובץ `.github/workflows/ci-deploy.yml`. תנאי הענף נשאר `main`. הגבילי את הרשאות הכתיבה במאגר לחשבון שלך.

בחרי **Actions → CI and Render deployment → Run workflow** ובחרי ב־`main`. כל Pull Request מריץ בדיקות. push או הרצה ידנית ב־`main` מפעילים את משימת הפריסה אחרי שהבדיקות עברו. המשימה מחילה מיגרציות ושולחת ל־Render את מזהה הגרסה שנבדקה. ריצות הפריסה מתוזמנות בטור.

בדקי ב־**Render → Events** שהגרסה הצפויה עברה ל־Live. `/healthz` מאמת שהשרת זמין. בדקי את מזהה הגרסה ומצב הפריסה בחלון Events. אם בקשת הפריסה קיבלה שגיאת תקשורת, בדקי קודם אם Render קיבל אותה כדי להימנע משליחה כפולה.

## 7. היכנסי כמנהלת, צמדי את WhatsApp ובדקי את הזרימה

1. פתחי את האתר ב־HTTPS והיכנסי לחשבון המנהל עם הסיסמה וקוד האימות. אחרי שווידאת שאת יכולה להיכנס לחשבון, הסירי מ־Render את `INITIAL_OWNER_PASSWORD` ואת `INITIAL_OWNER_TOTP_SECRET`. השרת ישתמש בחשבון שנשמר במסד. השאירי את `SESSION_SECRET` ואת `APP_ENCRYPTION_KEY` כפי שהם.
2. פתחי את **הגדרות → חיבור WhatsApp** ולחצי על **חיבור WhatsApp**. השתמשי ב־**רענון מצב** אם קוד ה־QR עדיין נטען. ב־WhatsApp בטלפון פתחי **מכשירים מקושרים → קישור מכשיר** וסרקי את הקוד שמופיע בחשבון המנהל.
3. שלחי הודעת ניסיון מחשבון WhatsApp שני או בקשי מאיש קשר שמסכים לכך לשלוח הודעה. בדקי שהשיחה מופיעה בתיבה לאחר סנכרון. פתחי אותה ובדקי את ההיסטוריה ואת סטטוס המענה.
4. צרי חשבון `agent` תחת **הגדרות → משתמשים** ואפשרי לו לקרוא את שיחת הניסיון תחת **מדיניות שיחות**. התחברי אליו בחלון נפרד ושמרי טיוטה. בדקי בחשבון המנהל שהטיוטה מופיעה ב־**אישורים**. אחרי האישור, בקשי שליחה פעם אחת ובדקי את המצב ב־**תיבת יוצא** וגם בטלפון של הנמען.
5. אשרי טיוטה נוספת, שלחי הודעה נכנסת חדשה וסנכרני לפני השליחה. בדקי שהטיוטה הקודמת דורשת חידוש במקום להישלח בהקשר שכבר השתנה.
6. בדקי שהודעות ואישורים נשארים זמינים לאחר אתחול ושהתחברות מחדש ל־WhatsApp משתמשת בצימוד שנשמר. אם מצב השליחה אינו ידוע, בדקי את השיחה ב־WhatsApp לפני שתנסי שוב.

## 8. הגדירי את Instinct

1. השתמשי בחשבון `agent` ייעודי ל־Instinct. העניקי לו גישה לקריאה רק בשיחות שבחרת דרך **הגדרות → מדיניות שיחות**. אם תרצי לאפשר שליחה ללא אישור פרטני בשיחה מסוימת, הגדירי שם מכסה ותוקף. התחילי עם אישור ידני בזמן בדיקת החיבור.
2. הזיני במוצר Instinct את כתובת ה־HTTPS של Render ואת פרטי החשבון הייעודי דרך מנגנון האישורים המאובטח שלו. השאירי את סיסמת המנהל ואת סודות הספקים אצלך.
3. העתיקי את ההוראות הבאות למשימה של Instinct. החליפי את `[כתובת האתר]` בכתובת השירות בפועל.

   ```text
   פתח בדפדפן את [כתובת האתר] והתחבר באמצעות חשבון העוזר שהוגדר למשימה.
   בעמוד סנכרון, לחץ פעם אחת על ״סנכרון עכשיו״. המתן לסיום ורענן את המצב לפי הצורך.
   עבור לתיבת הנכנס. עבור כל שיחה נגישה שממתינה למענה, קרא את ההודעות האחרונות ושמור טיוטה מתאימה. היצמד למידע שקיים בשיחה.
   השאר טיוטה שממתינה לאישור בתור. בקש שליחה רק מטיוטה שאושרה או כשמדיניות השיחה מאפשרת במפורש שליחה ללא אישור פרטני.
   בדוק את תיבת היוצא לפני כל ניסיון נוסף. במצב שליחה לא ידוע עצור ודווח לבעלת החשבון כדי שתבדוק את השיחה ב־WhatsApp.
   בתום המשימה דווח בערוץ הקיים על טיוטות שממתינות לאישור, שליחות שהתקבלו, ושליחות שדורשות בדיקה. השתמש רק במסכי האתר ובפעולות שמופיעות בהם.
   ```

4. הריצי את המשימה ידנית פעם אחת בחשבון Instinct ובדקי את הסיכום ואת השינויים בתיבה. אחרי שהבדיקה הצליחה, תזמני במוצר Instinct את השעות שמתאימות לך, למשל פעמיים ביום.

## שימוש ותפעול

- בשירות Free של Render פתיחה לאחר חוסר פעילות יכולה להתעכב בזמן שהשרת עולה. האפליקציה מתחברת ל־WhatsApp דרך סנכרון ושליחה לפי דרישה. בהודעות שהצטברו בזמן ניתוק, הייבוא תלוי בנתונים ש־WhatsApp מוסר כשהמכשיר מתחבר מחדש.
- Baileys הוא מתאם לא רשמי. WhatsApp עשוי להגביל חשבון או לשבור תאימות לאחר שינוי בפרוטוקול. התחילי עם מספר שאפשר לבדוק איתו וחברי רק חשבון שבשליטתך. ההיסטוריה החלקית מוצגת במסך השיחה, ואפשר להשלים אותה בעזרת ייבוא שיחה שייצאת בעצמך.
- עקבי אחר נפח השימוש בהגדרות וב־Supabase. נפח מסד הנתונים והמדיה נספרים במכסות הפרויקט. גבייה, שינה ומגבלות שימוש נקבעות לפי התוכניות שהפעלת אצל הספקים.
- לגיבוי, שמרי באופן מוצפן גיבוי של PostgreSQL ועותק נפרד של קובצי ה־Storage. שמרי את `APP_ENCRYPTION_KEY` בנפרד, גם בעותק מאובטח שאפשר לגשת אליו אם חשבון הספק לא זמין. אובדן המפתח מונע פענוח של גיבוי ההודעות והמדיה. בדקי שחזור בפרויקט מבודד לפני שימוש בגיבוי בשירות החי.
- תוכן רשומות ותמונות מוצפן ברמת האפליקציה. המסד מחזיק גם מזהים פנימיים, סטטוסים וזמני מיון שהשרת צריך לשאילתות. סודות הפריסה נשארים בטפסי GitHub ו־Render, ומפתח Storage נשאר בסביבת השרת.
