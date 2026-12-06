import { mkdirSync } from 'node:fs'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import bcrypt from 'bcryptjs'
import { cors } from 'hono/cors'
import { serveStatic } from 'hono/bun'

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
app.use('*', cors())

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
`)

app.get('/api/v1/health', (c) => c.json({ ok: true }))

app.get('/api/v1/notes', (c) => {
  // Use creation time for newest-first ordering; id breaks ties for notes created in the same second.
  const rows = db.query('SELECT id, body, created_at FROM notes ORDER BY created_at DESC, id DESC').all() as Note[]
  return c.json({ notes: rows })
})
app.post('/api/login', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Request body must be valid JSON' }, 400)
  }
  if (typeof body !== 'object' || body === null) {
    return c.json({ error: 'Request body must be a JSON object' }, 400)
  }

  const request = body as { email?: unknown; password?: unknown }
  const email = typeof request.email === 'string' ? request.email.trim() : ''
  const password = typeof request.password === 'string' ? request.password : ''

  if (!email || !password) {
    return c.json({ error: 'Email and password are required' }, 400)
  }
  return c.json({ ok: true, message: 'Credentials received' })
})
app.post('/api/register', async (c) => {

});

app.get('/api/chats', (c) => {
  const chats = db.query(
    'SELECT id, title, updated_at FROM chats ORDER BY updated_at DESC, id DESC',
  ).all()
  return c.json({ chats })
})

app.post('/api/chats', (c) => {
  const result = db.query('INSERT INTO chats DEFAULT VALUES').run()
  return c.json({ id: Number(result.lastInsertRowid) }, 201)
})

app.get('/api/chats/:id', (c) => {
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

  

app.delete('/api/v1/notes/:id', (c) => {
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
