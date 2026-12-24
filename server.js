'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createClient } = require('@libsql/client');

// Автоматически загружаем .env, если файл существует (Node.js 20.12+)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const TURSO_URL = process.env.TURSO_DATABASE_URL;
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN;
const isTurso = Boolean(TURSO_URL);

const SESSION_COOKIE = 'wt_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней

/* ==========================================================================
   1. Подключение к Turso (libSQL) или локальному файлу workouts.db
   ========================================================================== */
const db = createClient(
  isTurso
    ? { url: TURSO_URL, authToken: TURSO_TOKEN }
    : { url: `file:${path.join(__dirname, 'workouts.db')}` }
);

/**
 * Инициализирует таблицы и выполняет безопасную миграцию существующей БД.
 */
async function initDb() {
  await db.batch(
    [
      'PRAGMA foreign_keys = ON',
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS workouts (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        date TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS exercises (
        id TEXT PRIMARY KEY,
        workout_id TEXT NOT NULL,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS sets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        exercise_id TEXT NOT NULL,
        reps REAL NOT NULL DEFAULT 0,
        weight REAL NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
      )`
    ],
    'write'
  );

  // Миграция: если таблица workouts существовала без колонки user_id, добавляем её
  const tableInfo = await db.execute('PRAGMA table_info(workouts)');
  const hasUserId = tableInfo.rows.some((row) => String(row.name) === 'user_id');
  if (!hasUserId) {
    await db.execute('ALTER TABLE workouts ADD COLUMN user_id TEXT');
  }
}

/* ==========================================================================
   2. Безопасность: хэширование паролей и сессии
   ========================================================================== */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const result = {};
  header.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = decodeURIComponent(pair.slice(idx + 1).trim());
    result[key] = val;
  });
  return result;
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  await db.execute({
    sql: 'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    args: [token, userId, now, expiresAt]
  });
  return token;
}

async function getAuthenticatedUser(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;

  const res = await db.execute({
    sql: `SELECT u.id, u.username, s.expires_at
          FROM sessions s
          JOIN users u ON u.id = s.user_id
          WHERE s.token = ?`,
    args: [token]
  });

  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  if (Number(row.expires_at) < Date.now()) {
    await db.execute({ sql: 'DELETE FROM sessions WHERE token = ?', args: [token] });
    return null;
  }

  return {
    id: String(row.id),
    username: String(row.username),
    token
  };
}

let initPromise = null;
function ensureDbInitialized() {
  if (!initPromise) {
    initPromise = initDb().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

function setSessionCookie(res, token) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=Lax`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`
  );
}

/* ==========================================================================
   3. Операции с тренировками (строго по user_id)
   ========================================================================== */

/**
 * Возвращает тренировки только указанного пользователя.
 */
async function getUserWorkouts(userId) {
  const workoutsRes = await db.execute({
    sql: 'SELECT id, name, date, created_at FROM workouts WHERE user_id = ? ORDER BY date DESC, created_at DESC',
    args: [userId]
  });

  if (workoutsRes.rows.length === 0) {
    return [];
  }

  const [exercisesRes, setsRes] = await db.batch(
    [
      {
        sql: `SELECT e.id, e.workout_id, e.name
              FROM exercises e
              JOIN workouts w ON w.id = e.workout_id
              WHERE w.user_id = ?
              ORDER BY e.sort_order ASC`,
        args: [userId]
      },
      {
        sql: `SELECT s.exercise_id, s.reps, s.weight
              FROM sets s
              JOIN exercises e ON e.id = s.exercise_id
              JOIN workouts w ON w.id = e.workout_id
              WHERE w.user_id = ?
              ORDER BY s.sort_order ASC`,
        args: [userId]
      }
    ],
    'read'
  );

  const setsByExercise = new Map();
  for (const row of setsRes.rows) {
    const exId = String(row.exercise_id);
    if (!setsByExercise.has(exId)) {
      setsByExercise.set(exId, []);
    }
    setsByExercise.get(exId).push({
      reps: Number(row.reps),
      weight: Number(row.weight)
    });
  }

  const exercisesByWorkout = new Map();
  for (const row of exercisesRes.rows) {
    const wId = String(row.workout_id);
    const exId = String(row.id);
    if (!exercisesByWorkout.has(wId)) {
      exercisesByWorkout.set(wId, []);
    }
    exercisesByWorkout.get(wId).push({
      id: exId,
      name: String(row.name),
      sets: setsByExercise.get(exId) || []
    });
  }

  return workoutsRes.rows.map((row) => {
    const id = String(row.id);
    return {
      id,
      name: String(row.name),
      date: String(row.date),
      createdAt: Number(row.created_at),
      exercises: exercisesByWorkout.get(id) || []
    };
  });
}

/**
 * Сохраняет новую тренировку с привязкой к userId.
 */
async function createWorkout(userId, payload) {
  const workout = {
    id: typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : crypto.randomUUID(),
    name: String(payload.name || '').trim(),
    date: String(payload.date || '').trim(),
    createdAt: Number(payload.createdAt) || Date.now(),
    exercises: []
  };

  if (!workout.name || !workout.date) {
    throw new Error('Название тренировки и дата обязательны');
  }

  const rawExercises = Array.isArray(payload.exercises) ? payload.exercises : [];
  rawExercises.forEach((ex) => {
    const exName = String(ex.name || '').trim();
    const rawSets = Array.isArray(ex.sets) ? ex.sets : [];
    const validSets = rawSets
      .map((s) => ({
        reps: Number(s.reps) || 0,
        weight: Number(s.weight) || 0
      }))
      .filter((s) => s.reps > 0 || s.weight > 0);

    if (exName && validSets.length > 0) {
      workout.exercises.push({
        id: typeof ex.id === 'string' && ex.id.trim() ? ex.id.trim() : crypto.randomUUID(),
        name: exName,
        sets: validSets
      });
    }
  });

  if (workout.exercises.length === 0) {
    throw new Error('Добавьте минимум 1 упражнение с хотя бы 1 заполненным подходом');
  }

  const statements = [
    {
      sql: 'INSERT INTO workouts (id, user_id, name, date, created_at) VALUES (?, ?, ?, ?, ?)',
      args: [workout.id, userId, workout.name, workout.date, workout.createdAt]
    }
  ];

  workout.exercises.forEach((ex, exIdx) => {
    statements.push({
      sql: 'INSERT INTO exercises (id, workout_id, name, sort_order) VALUES (?, ?, ?, ?)',
      args: [ex.id, workout.id, ex.name, exIdx]
    });

    ex.sets.forEach((s, setIdx) => {
      statements.push({
        sql: 'INSERT INTO sets (exercise_id, reps, weight, sort_order) VALUES (?, ?, ?, ?)',
        args: [ex.id, s.reps, s.weight, setIdx]
      });
    });
  });

  await db.batch(statements, 'write');
  return workout;
}

/**
 * Удаляет тренировку только если она принадлежит userId.
 */
async function deleteWorkout(userId, workoutId) {
  const res = await db.batch(
    [
      'PRAGMA foreign_keys = ON',
      { sql: 'DELETE FROM workouts WHERE id = ? AND user_id = ?', args: [workoutId, userId] }
    ],
    'write'
  );
  return (res[1]?.rowsAffected || 0) > 0;
}

/* ==========================================================================
   4. HTTP-утилиты и раздача статики
   ========================================================================== */
const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'application/javascript; charset=utf-8' }
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8'
  });
  res.end(body);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Слишком большой размер запроса'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Некорректный JSON'));
      }
    });
    req.on('error', reject);
  });
}

/* ==========================================================================
   5. HTTP-сервер и экспорт для Vercel Serverless
   ========================================================================== */
async function handleRequest(req, res) {
  await ensureDbInitialized();
  const urlPath = (req.url || '/').split('?')[0];

  // API: проверка состояния
  if (req.method === 'GET' && urlPath === '/api/health') {
    sendJson(res, 200, { ok: true, db: isTurso ? 'turso' : 'sqlite-local' });
    return;
  }

  // API: регистрация
  if (req.method === 'POST' && urlPath === '/api/auth/register') {
    try {
      const body = await readRequestBody(req);
      const username = String(body.username || '').trim();
      const password = String(body.password || '');

      if (username.length < 3) {
        sendJson(res, 400, { error: 'Имя пользователя должно содержать минимум 3 символа' });
        return;
      }
      if (password.length < 4) {
        sendJson(res, 400, { error: 'Пароль должен содержать минимум 4 символа' });
        return;
      }

      const existing = await db.execute({
        sql: 'SELECT id FROM users WHERE LOWER(username) = LOWER(?)',
        args: [username]
      });
      if (existing.rows.length > 0) {
        sendJson(res, 409, { error: 'Пользователь с таким именем уже существует' });
        return;
      }

      const userId = crypto.randomUUID();
      const passwordHash = hashPassword(password);
      await db.execute({
        sql: 'INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)',
        args: [userId, username, passwordHash, Date.now()]
      });

      const token = await createSession(userId);
      setSessionCookie(res, token);
      sendJson(res, 201, { user: { id: userId, username } });
    } catch (err) {
      console.error('Register error:', err);
      sendJson(res, 400, { error: err.message || 'Ошибка регистрации' });
    }
    return;
  }

  // API: вход
  if (req.method === 'POST' && urlPath === '/api/auth/login') {
    try {
      const body = await readRequestBody(req);
      const username = String(body.username || '').trim();
      const password = String(body.password || '');

      if (!username || !password) {
        sendJson(res, 400, { error: 'Введите имя пользователя и пароль' });
        return;
      }

      const resUser = await db.execute({
        sql: 'SELECT id, username, password_hash FROM users WHERE LOWER(username) = LOWER(?)',
        args: [username]
      });

      if (resUser.rows.length === 0) {
        sendJson(res, 401, { error: 'Неверное имя пользователя или пароль' });
        return;
      }

      const userRow = resUser.rows[0];
      if (!verifyPassword(password, userRow.password_hash)) {
        sendJson(res, 401, { error: 'Неверное имя пользователя или пароль' });
        return;
      }

      const userId = String(userRow.id);
      const canonicalUsername = String(userRow.username);
      const token = await createSession(userId);
      setSessionCookie(res, token);
      sendJson(res, 200, { user: { id: userId, username: canonicalUsername } });
    } catch (err) {
      console.error('Login error:', err);
      sendJson(res, 500, { error: 'Ошибка входа' });
    }
    return;
  }

  // API: выход
  if (req.method === 'POST' && urlPath === '/api/auth/logout') {
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (token) {
      await db.execute({ sql: 'DELETE FROM sessions WHERE token = ?', args: [token] }).catch(() => {});
    }
    clearSessionCookie(res);
    sendJson(res, 200, { ok: true });
    return;
  }

  // API: текущий пользователь
  if (req.method === 'GET' && urlPath === '/api/auth/me') {
    try {
      const user = await getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Не авторизован' });
        return;
      }
      sendJson(res, 200, { user: { id: user.id, username: user.username } });
    } catch (err) {
      sendJson(res, 500, { error: 'Ошибка проверки сессии' });
    }
    return;
  }

  // API: получить тренировки текущего пользователя
  if (req.method === 'GET' && urlPath === '/api/workouts') {
    try {
      const user = await getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Требуется авторизация' });
        return;
      }
      const workouts = await getUserWorkouts(user.id);
      sendJson(res, 200, { workouts });
    } catch (err) {
      console.error('GET /api/workouts error:', err);
      sendJson(res, 500, { error: 'Ошибка чтения базы данных' });
    }
    return;
  }

  // API: создать тренировку для текущего пользователя
  if (req.method === 'POST' && urlPath === '/api/workouts') {
    try {
      const user = await getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Требуется авторизация' });
        return;
      }
      const body = await readRequestBody(req);
      const created = await createWorkout(user.id, body);
      sendJson(res, 201, { workout: created });
    } catch (err) {
      sendJson(res, 400, { error: err.message || 'Ошибка сохранения тренировки' });
    }
    return;
  }

  // API: удалить тренировку текущего пользователя по ID
  if (req.method === 'DELETE' && urlPath.startsWith('/api/workouts/')) {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      sendJson(res, 401, { error: 'Требуется авторизация' });
      return;
    }

    const id = decodeURIComponent(urlPath.slice('/api/workouts/'.length)).trim();
    if (!id) {
      sendJson(res, 400, { error: 'Не указан ID тренировки' });
      return;
    }

    try {
      const deleted = await deleteWorkout(user.id, id);
      if (!deleted) {
        sendJson(res, 404, { error: 'Тренировка не найдена' });
        return;
      }
      sendJson(res, 200, { deleted: true, id });
    } catch (err) {
      console.error('DELETE /api/workouts error:', err);
      sendJson(res, 500, { error: 'Ошибка удаления тренировки' });
    }
    return;
  }

  // Статические файлы фронтенда (из папки public/)
  if (req.method === 'GET' && STATIC_FILES[urlPath]) {
    const { file, type } = STATIC_FILES[urlPath];
    const filePath = path.join(__dirname, 'public', file);
    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Файл не найден');
        return;
      }
      res.writeHead(200, { 'Content-Type': type });
      res.end(content);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: 'Маршрут не найден' }));
}

module.exports = handleRequest;

if (require.main === module) {
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error('Unhandled request error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ error: 'Внутренняя ошибка сервера' }));
    });
  });

  ensureDbInitialized()
    .then(() => {
      server.listen(PORT, HOST, () => {
        console.log(`Workout Tracker server running at http://${HOST}:${PORT}`);
        console.log(
          isTurso
            ? `Connected to Turso: ${TURSO_URL}`
            : `Connected to local SQLite: ${path.join(__dirname, 'workouts.db')}`
        );
      });
    })
    .catch((err) => {
      console.error('Database initialization failed:', err);
      process.exit(1);
    });
}
