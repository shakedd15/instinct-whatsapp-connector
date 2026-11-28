# Instinct Inbox

תיבת דואר אישית בעברית לניהול השיחות מחשבון WhatsApp שלך. אפשר למיין שיחות שממתינות למענה, לקרוא את ההיסטוריה שנקלטה, להגיש טיוטות, לאשר אותן ולבדוק מה קרה לכל בקשת שליחה.

Express מגיש את דפי React ברינדור בצד השרת. בגרסה החיה, Supabase שומר את תוכן הרשומות המוצפן ב־PostgreSQL ואת התמונות המוצפנות ב־Storage פרטי. Render מריץ את השרת. GitHub Actions מריץ בדיקות ומבקש מ־Render לפרוס את הגרסה שעברה אותן.

## הרצת הדגמה במחשב

נדרש Node.js 24. ההדגמה משתמשת בשיחות לדוגמה ובנתונים בזיכרון שנמחקים באתחול.

```sh
cd ~/Documents/personal/dev/instinct-inbox
npm ci
cp -n .env.example .env
node --input-type=module -e 'import { randomBytes } from "node:crypto"; console.log("APP_ENCRYPTION_KEY=" + randomBytes(32).toString("base64")); console.log("SESSION_SECRET=" + randomBytes(32).toString("hex")); console.log("DEMO_OWNER_PASSWORD=" + randomBytes(16).toString("hex")); console.log("DEMO_AGENT_PASSWORD=" + randomBytes(16).toString("hex"));'
```

החליפי ב־`.env` את ארבעת הערכים הריקים בערכים מהפקודה. הריצי את השרת ופתחי את `http://localhost:3000` בדפדפן.

```sh
npm run dev
```

היכנסי בתור `owner` עם `DEMO_OWNER_PASSWORD` או בתור `agent` עם `DEMO_AGENT_PASSWORD`. בחרי **סנכרון → סנכרון עכשיו** כדי לראות את השיחות לדוגמה. אפשר לפתוח חלון פרטי נוסף כדי לבדוק את זרימת האישור בשני החשבונות.

## בדיקות

```sh
npm run check
npm run test:e2e
```

`check` מריץ בדיקת טיפוסים, בדיקות והרכבה של השרת ומשאבי הדפדפן. בדיקות הקצה משתמשות בהדגמה המקומית עם נתונים מדומים.

## מעבר לחשבון האמיתי

המדריך כולל את התקנת המתאם, העלאה ידנית למאגר הפרטי `shakedd15/instinct-inbox`, הקמת Supabase ו־Render, פריסה באמצעות GitHub Actions, צימוד WhatsApp והגדרת Instinct. [מדריך ההקמה שלב אחר שלב](docs/START-HERE.he.md)
# instinct-whatsapp-connector
