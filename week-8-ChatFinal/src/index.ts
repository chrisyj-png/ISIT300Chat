import { mkdirSync } from 'node:fs'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { cors } from 'hono/cors'
import { serveStatic } from 'hono/bun'
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'

type Note = {
  id: number
  body: string
  created_at: string
}

type ChatMessage = {
  role: 'user' | 'assistant'
  content: string
}

type ChatRow = {
  id: number
  title: string
  messages: string
  created_at: string
  updated_at: string
}

type UserRow = {
  id: number
  email: string
  password_hash: string
}

const SESSION_COOKIE = 'session_id'
const IS_SECURE = process.env.NODE_ENV === 'production'
const SESSION_MAX_AGE = 60 * 60 * 24 * 7 // 7 days in seconds

function isChatMessage(value: unknown): value is ChatMessage {
  if (typeof value !== 'object' || value === null) return false
  const message = value as Record<string, unknown>
  return (message.role === 'user' || message.role === 'assistant') &&
    typeof message.content === 'string'
}

function parseChatMessages(serialized: string): ChatMessage[] {
  const messages: unknown = JSON.parse(serialized)
  if (!Array.isArray(messages) || !messages.every(isChatMessage)) {
    throw new Error('Stored chat messages are invalid')
  }
  return messages
}

mkdirSync('data', { recursive: true })

const app = new Hono()
const db = new Database('data/app.db')
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://ollama:11434"
const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "gemma3:270m"


// Allow the separately hosted HTTP frontend to call the API, including preflighted POST and DELETE requests.
app.use('*', cors({ origin: 'http://localhost:8080', credentials: true }))



db.exec(`
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT 'New chat',
    messages TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`)

/** Notes CRUD (and similar) require a valid session cookie. */
function requireAuth(c: Context): { id: number; email: string } | Response {
  const user = getSessionUser(c)
  if (!user) {
    return c.json(
      {
        error: 'unauthenticated',
        message: 'Sign in required. Open /login.html, then retry with credentials included.',
      },
      401,
    )
  }
  return user
}

app.get('/api/v1/notes', (c) => {
  const auth = requireAuth(c)
  if (auth instanceof Response) {
    return auth
  }
  // Use creation time for newest-first ordering; id breaks ties for notes created in the same second.
  const rows = db.query('SELECT id, body, created_at FROM notes ORDER BY created_at DESC, id DESC').all() as Note[]
  return c.json({ notes: rows, user: auth })
})

app.post('/api/v1/notes', async (c) => {
  const auth = requireAuth(c)
  if (auth instanceof Response) {
    return auth
  }

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'invalid_request', message: 'Request body must be valid JSON.' }, 400)
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !('body' in body) ||
    typeof body.body !== 'string' ||
    body.body.trim().length === 0
  ) {
    return c.json({ error: 'invalid_request', message: 'Note body is required.' }, 400)
  }

  const result = db.query('INSERT INTO notes (body) VALUES (?)').run(body.body.trim())
  return c.json({ id: Number(result.lastInsertRowid) }, 201)
})
function getSessionUser(c: Context): { id: number; email: string } | null {
  const sessionId = getCookie(c, SESSION_COOKIE)
  if (!sessionId) {
    return null
  }
  const row = db
    .query(
      `SELECT users.id AS id, users.email AS email
       FROM sessions
       JOIN users ON users.id = sessions.user_id
       WHERE sessions.id = ?`,
    )
    .get(sessionId) as { id: number; email: string } | undefined
  return row ?? null
}
/*
app.post('/api/login', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Request body must be valid JSON' }, 400)
  }
  if (typeof body !== 'object' || body === null) {
    return c.json({ error: 'Request body must be a JSON object' }, 400)
  } */

    app.post('/api/login', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    email?: string
    password?: string
  }

  const email = (body.email ?? '').trim().toLowerCase()
  const password = body.password ?? ''

  if (!email || !password) {
    return c.json({ error: 'email and password are required' }, 400)
  }

  const user = db.query('SELECT id, email, password_hash FROM users WHERE email = ?').get(email) as
    | UserRow
    | undefined
  if (!user) {
    return c.json({ error: 'invalid email or password' }, 401)
  }

  const matches = await bcrypt.compare(password, user.password_hash)
  if (!matches) {
    return c.json({ error: 'invalid email or password' }, 401)
  }

  const sessionId = randomUUID()
  db.query('INSERT INTO sessions (id, user_id) VALUES (?, ?)').run(sessionId, user.id)

  setCookie(c, SESSION_COOKIE, sessionId, {
    httpOnly: true,
    path: '/',
    sameSite: 'Lax',
    secure: IS_SECURE,
    maxAge: SESSION_MAX_AGE,
  })

  return c.json({ ok: true, email: user.email })
})
  

  app.post('/api/register', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { 
      email?: string 
      password?: string 
    }
    const email = (body.email ?? '').trim().toLowerCase()
    const password = body.password ?? '';

    if(!email || !password) {
      return c.json({ error: 'Email and password fields are required' }, 400)
    }

    if(password.length < 8) {
      return c.json({ error: 'Password must be at least 8 characters long' }, 400)
    }

    const existing = db.query('SELECT id FROM users WHERE email = ?').get(email) as {id: number} | undefined
    if(existing) {
      return c.json({ error: 'Email is already registered' }, 409)
    }

    const password_hash = await bcrypt.hash(password, 10)
    const result = db.query('INSERT INTO users (email, password_hash) VALUES (?, ?)').run(email, password_hash)
    const userId = Number(result.lastInsertRowid)
    const sessionId = randomUUID()
    db.query('INSERT INTO sessions (id, user_id) VALUES (?, ?)').run(sessionId, userId)

    setCookie(c, SESSION_COOKIE, sessionId, {
      httpOnly: true,
      path: '/',
      sameSite: 'Lax',
      secure: IS_SECURE,
      maxAge: SESSION_MAX_AGE,
    })

    return c.json({ ok: true, id: userId, email }, 201)

  })

app.get('/api/chats', (c) => {
  const auth = requireAuth(c)
  if (auth instanceof Response) {
    return auth
  }

  const chats = db.query(
    'SELECT id, title, updated_at FROM chats ORDER BY updated_at DESC, id DESC',
  ).all()
  return c.json({ chats })
})

app.post('/api/chats', (c) => {
  const auth = requireAuth(c)
  if (auth instanceof Response) {
    return auth
  }

  const result = db.query('INSERT INTO chats DEFAULT VALUES').run()
  return c.json({ id: Number(result.lastInsertRowid) }, 201)
})

app.get('/api/chats/:id', (c) => {
  const auth = requireAuth(c)
  if (auth instanceof Response) {
    return auth
  }

  const rawId = c.req.param('id')
  const id = Number(rawId)
  if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(id)) {
    return c.json({ error: 'Chat id must be a positive integer' }, 400)
  }

  const chat = db.query('SELECT * FROM chats WHERE id = ?').get(id) as ChatRow | undefined
  if (!chat) return c.json({ error: 'Chat not found' }, 404)

  try {
    return c.json({ ...chat, messages: parseChatMessages(chat.messages) })
  } catch (error) {
    console.error(`Could not read messages for chat ${id}:`, error)
    return c.json({ error: 'Chat history is invalid' }, 500)
  }
})

/*app.post('/api/v1/notes', async (c) => {
  const body = await c.req.json() as { body?: string }
  if (!body.body || body.body.trim().length === 0) {
    return c.json({ error: 'Note body is required' }, 400)
  }
  const result = db.query('INSERT INTO notes (body) VALUES (?)').run(body.body)
  return c.json({ id: Number(result.lastInsertRowid) }, 201)
})*/


app.get("/api/ollama-status", async (c) => {
  try {
    const response = await fetch(`${OLLAMA_URL}/api/tags`)
    if (!response.ok) {
      return c.json({ ok: false, error: `Ollama returned ${response.status}` }, 503)
    }
    const payload = (await response.json()) as { models?: Array<{ name?: string }> }
    const models = (payload.models ?? [])
      .map((model) => model.name ?? "")
      .filter((name) => name.length > 0)
    return c.json({ ok: true, ollamaUrl: OLLAMA_URL, models })
  } catch (error) {
    return c.json({ ok: false, error: String(error) }, 503)
  }
})
 
app.post('/api/chat', async (c) => {
  const auth = requireAuth(c)
  if (auth instanceof Response) {
    return auth
  }

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Request body must be valid JSON' }, 400)
  }

  if (typeof body !== 'object' || body === null) {
    return c.json({ error: 'Request body must be a JSON object' }, 400)
  }
  const request = body as { chatId?: unknown; message?: unknown }
  if (typeof request.chatId !== 'number' || !Number.isSafeInteger(request.chatId) || request.chatId < 1) {
    return c.json({ error: 'A valid chatId is required' }, 400)
  }
  if (typeof request.message !== 'string' || request.message.trim().length === 0) {
    return c.json({ error: 'A non-empty message is required' }, 400)
  }

  const chatId = request.chatId
  const message = request.message.trim()
  const chat = db.query('SELECT title, messages FROM chats WHERE id = ?').get(chatId) as
    { title: string; messages: string } | undefined
  if (!chat) return c.json({ error: 'Chat not found' }, 404)

  let history: ChatMessage[]
  try {
    history = parseChatMessages(chat.messages)
  } catch (error) {
    console.error(`Could not read messages for chat ${chatId}:`, error)
    return c.json({ error: 'Chat history is invalid' }, 500)
  }

  let response: Response
  try {
    response = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        messages: [...history, { role: 'user', content: message }],
        stream: false,
      }),
    })
  } catch (error) {
    console.error('Could not reach Ollama:', error)
    return c.json({ error: 'Could not reach Ollama' }, 502)
  }

  if (!response.ok) {
    return c.json({ error: `Ollama returned ${response.status}` }, 502)
  }
  let payload: { message?: { content?: string }; error?: string }
  try {
    payload = await response.json()
  } catch (error) {
    console.error('Ollama returned an unreadable response:', error)
    return c.json({ error: 'Ollama returned an unreadable response' }, 502)
  }
  if (payload.error) {
    return c.json({ error: payload.error }, 502)
  }
  const reply = payload.message?.content?.trim()
  if (!reply) {
    return c.json({ error: 'Empty reply from Ollama' }, 502)
  }

  const messages = [...history, { role: 'user' as const, content: message },
    { role: 'assistant' as const, content: reply }]
  const title = history.length === 0
    ? `${message.slice(0, 47)}${message.length > 47 ? '…' : ''}`
    : chat.title
  db.query(
    'UPDATE chats SET title = ?, messages = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
  ).run(title, JSON.stringify(messages), chatId)
  return c.json({ reply, messages, source: 'ollama', model: OLLAMA_MODEL })
})

app.get('/api/me/', (c) => {
  const user = getSessionUser(c)
  if (!user) {
    return c.json({ error: 'Not authenticated' }, 401)
  }
  return c.json({ok: true, id: user.id, email: user.email })
})

app.post('api/logout', (c) => {
  const sessionId = getCookie(c, SESSION_COOKIE)
  if (sessionId) {
    db.query('DELETE FROM sessions WHERE id = ?').run(sessionId)
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
  }
  return c.json({ ok: true })
})
  

app.delete('/api/v1/notes/:id', (c) => {
   const auth = requireAuth(c)
  if (auth instanceof Response) {
    return auth
  }
  // Reject malformed ids before querying SQLite, and report when no note matched the id.
  const rawId = c.req.param('id')
  const id = Number(rawId)
  if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(id)) {
    return c.json({ error: 'Note id must be a positive integer' }, 400)
  }

  const result = db.query('DELETE FROM notes WHERE id = ?').run(id)
  if (result.changes === 0) {
    return c.json({ error: 'Note not found' }, 404)
  }

  return c.body(null, 204)
})

app.use('/*', serveStatic({ root: './public' }))

export default {
  port: 3010,
  hostname: '0.0.0.0',
  fetch: app.fetch,
}

