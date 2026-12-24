# 🏋️ Workout Tracker (Трекер тренировок)

Full-stack веб-приложение для учёта силовых тренировок с регистрацией/авторизацией пользователей и хранением данных в **Turso (libSQL / SQLite)**.

## 🌐 Демо (Vercel)
- **Live URL:** https://training-tracker-ten-sigma.vercel.app
- **GitHub:** https://github.com/ilhomk417-bot/trainig-tracker-

## ✨ Возможности
- Регистрация и вход пользователей (`scrypt` + `HttpOnly` cookie-сессии), отображение тренировок только текущего пользователя.
- Создание тренировок с динамическими упражнениями, подходами (повторения / вес) и автодополнением названий (`<datalist>`).
- История тренировок с поиском в реальном времени, сводкой объёма и раскрытием деталей.
- График прогресса на HTML5 Canvas с поддержкой `devicePixelRatio` и расчётом ключевых метрик.

## 🛠 Стек
- **Frontend:** HTML5, CSS3, Vanilla JS (`public/`)
- **Backend:** Node.js (`server.js`, `api/[...path].js` для Vercel Serverless)
- **База данных:** Turso (`@libsql/client`) с локальным фоллбеком на `workouts.db`

## 🚀 Локальный запуск
```powershell
npm install
copy .env.example .env
# Заполните TURSO_DATABASE_URL и TURSO_AUTH_TOKEN в .env (необязательно для локального SQLite)
node server.js
```
Приложение откроется на `http://127.0.0.1:3000`.
