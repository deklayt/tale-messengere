# Сборка APK для Android (TALE)

Готовый `.apk` здесь собрать нельзя — нужны Android Studio на твоём компьютере.  
Ниже — короткий путь через **Capacitor**.

## Что получится

Приложение TALE как обычный APK: своя иконка, без обязательного открытия Chrome.  
Сервер по-прежнему запускается на компьютере/VPS; в приложении указываешь его адрес.

## Требования на ПК

1. **Node.js 18+** — https://nodejs.org  
2. **Android Studio** — https://developer.android.com/studio  
   - при установке отметь Android SDK, SDK Platform 34, Build-Tools  
3. Переменная `ANDROID_HOME` (обычно Android Studio сама подсказывает)

## Шаги

### 1. Сервер (как раньше)

```bash
cd messenger-v2
npm install
npm start
```

Узнай IP компьютера в Wi‑Fi (`ipconfig` / `ip a`), например `192.168.1.10`.

### 2. Подготовка веб-части для Capacitor

В **новой** папке (рядом или внутри):

```bash
npm create @capacitor/app@latest tale-apk
# Framework: none / blank
# App ID: com.tale.app
# App name: TALE

cd tale-apk
```

Скопируй содержимое `messenger-v2/public/` в `tale-apk/www/`  
(замени файлы, которые там есть).

### 3. Capacitor

```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init "TALE" "com.tale.app" --web-dir www
npx cap add android
npx cap sync
```

### 4. Сборка APK

```bash
npx cap open android
```

Откроется Android Studio → **Build → Build Bundle(s) / APK(s) → Build APK(s)**.  
Готовый файл: `android/app/build/outputs/apk/debug/app-debug.apk`.

Установи на телефон (разреши установку из неизвестных источников).

### 5. Первый запуск на телефоне

1. Компьютер и телефон в **одной Wi‑Fi**.  
2. Сервер запущен (`npm start`).  
3. В TALE нажми **«Адрес сервера»** → введи  
   `http://192.168.1.10:3000` (свой IP).  
4. «Сохранить и подключить» → войди по логину или телефону (код `1234`).

## Без VPN

- Одна домашняя/офисная Wi‑Fi — VPN **не нужен**.  
- Из другой сети — выложи сервер в интернет (VPS) или туннель:

```bash
# пример с Cloudflare Tunnel или ngrok
ngrok http 3000
# в приложении укажи выданный https://....ngrok.io
```

## Важно

- `localhost` на телефоне — это сам телефон, не ПК. Всегда указывай IP или публичный URL.  
- Звонки в одной сети обычно работают; через интернет иногда нужен TURN-сервер.  
- Для Google Play нужна подпись release-APK и политика конфиденциальности.

Если нужна помощь с конкретным шагом Android Studio — напиши, на каком этапе застрял.
