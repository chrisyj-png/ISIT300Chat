const API_BASE = 'http://localhost:3010'

const form = document.getElementById('note-form')
const bodyInput = document.getElementById('note-body')
const notesList = document.getElementById('notes')
const empty = document.getElementById('empty')
const status = document.getElementById('status')
const authBar = document.getElementById('auth-bar')
const authMessage = document.getElementById('auth-message')
const authLinks = document.getElementById('auth-links')
const logoutButton = document.getElementById('logout-btn')
const notesPanel = document.getElementById('notes-panel')

function setStatus(message, isError = false) {
  status.textContent = message
  status.className = isError ? 'status error' : 'status'
}

function formatCreatedAt(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleString()
}

function showUnauthenticated(message) {
  notesList.replaceChildren()
  empty.hidden = true
  if (notesPanel) {
    notesPanel.hidden = true
  }
  if (authBar) {
    authBar.hidden = false
    authBar.className = 'auth-bar is-unauthenticated'
    authMessage.textContent = message

    const login = document.createElement('a')
    login.href = '/login.html'
    login.textContent = 'Log in'
    const register = document.createElement('a')
    register.href = '/register.html'
    register.textContent = 'register'
    authLinks.replaceChildren(login, document.createTextNode(' or '), register, document.createTextNode(' to use notes.'))
    logoutButton.hidden = true
  }
  setStatus(message, true)
}

function showAuthenticated(email) {
  if (notesPanel) {
    notesPanel.hidden = false
  }
  if (authBar) {
    authBar.hidden = false
    authBar.className = 'auth-bar is-authenticated'
    authMessage.replaceChildren(document.createTextNode('Signed in as '))
    const signedInEmail = document.createElement('strong')
    signedInEmail.textContent = email
    authMessage.append(signedInEmail, '.')
    authLinks.replaceChildren()
    logoutButton.hidden = false
  }
}

async function apiFetch(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  })
  const data = await response.json().catch(() => ({}))
  return { response, data }
}

function isUnauthenticated(response, data) {
  return response.status === 401 || data.error === 'unauthenticated'
}

async function logout() {
  logoutButton.disabled = true
  setStatus('Logging out…')
  try {
    const { response, data } = await apiFetch('/api/logout', { method: 'POST' })
    if (!response.ok || data.ok !== true) {
      throw new Error(data.message || `Logout failed (${response.status}).`)
    }
    window.location.href = '/login.html'
  } catch (error) {
    logoutButton.disabled = false
    setStatus(error instanceof Error ? error.message : String(error), true)
  }
}

async function loadNotes() {
  setStatus('Loading notes…')
  try {
    const { response, data } = await apiFetch('/api/v1/notes')

    if (isUnauthenticated(response, data)) {
      showUnauthenticated(data.message || 'Sign in required to access notes.')
      return
    }

    if (!response.ok) {
      throw new Error(data.message || data.error || `GET /api/v1/notes failed (${response.status})`)
    }

    const email = data.user?.email || 'signed-in user'
    showAuthenticated(email)

    const notes = Array.isArray(data.notes) ? data.notes : []
    notes.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))

    notesList.replaceChildren()
    empty.hidden = notes.length > 0

    for (const note of notes) {
      const item = document.createElement('li')
      item.className = 'note-card'

      const body = document.createElement('p')
      body.className = 'note-body'
      body.textContent = note.body

      const time = document.createElement('time')
      time.dateTime = note.created_at
      time.textContent = formatCreatedAt(note.created_at)

      const footer = document.createElement('div')
      footer.className = 'note-footer'

      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'delete-button'
      remove.textContent = 'Delete'
      remove.addEventListener('click', () => deleteNote(note.id))

      footer.append(time, remove)
      item.append(body, footer)
      notesList.appendChild(item)
    }

    setStatus(notes.length ? `${notes.length} note(s)` : 'No notes yet — add one.')
  } catch (error) {
    empty.hidden = true
    notesList.replaceChildren()
    setStatus(error instanceof Error ? error.message : String(error), true)
  }
}

async function createNote(body) {
  const { response, data } = await apiFetch('/api/v1/notes', {
    method: 'POST',
    body: JSON.stringify({ body }),
  })

  if (isUnauthenticated(response, data)) {
    showUnauthenticated(data.message || 'Sign in required to create notes.')
    throw new Error('unauthenticated')
  }

  if (!response.ok) {
    throw new Error(data.message || data.error || `POST /api/v1/notes failed (${response.status})`)
  }
}

async function deleteNote(id) {
  setStatus(`Deleting note ${id}…`)
  try {
    const { response, data } = await apiFetch(`/api/v1/notes/${id}`, { method: 'DELETE' })

    if (isUnauthenticated(response, data)) {
      showUnauthenticated(data.message || 'Sign in required to delete notes.')
      return
    }

    if (!response.ok) {
      throw new Error(data.message || data.error || `DELETE /api/v1/notes/${id} failed (${response.status})`)
    }
    await loadNotes()
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true)
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const body = bodyInput.value.trim()
  if (!body) {
    setStatus('Note body is required.', true)
    return
  }
  setStatus('Saving…')
  try {
    await createNote(body)
    bodyInput.value = ''
    await loadNotes()
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('unauthenticated'))) {
      setStatus(error instanceof Error ? error.message : String(error), true)
    }
  }
})

logoutButton.addEventListener('click', logout)
loadNotes()

 