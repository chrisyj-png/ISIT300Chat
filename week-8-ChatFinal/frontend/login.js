const API_URL = 'http://localhost:3010/api/login'

const form = document.querySelector('#login-form')
const submitButton = form.querySelector('button[type="submit"]')
const statusMessage = document.querySelector('#login-status')
const errorMessage = document.querySelector('#login-error')

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  errorMessage.textContent = ''
  errorMessage.hidden = true
  statusMessage.textContent = ''
  submitButton.disabled = true

  const formData = new FormData(form)
  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        email: formData.get('email'),
        password: formData.get('password'),
      }),
    })
    const result = await response.json()
    if (!response.ok) {
      throw new Error(result.error || `Login failed (${response.status}).`)
    }

    statusMessage.textContent = 'Login successful. Redirecting…'
    window.location.href = 'http://localhost:8080/'
  } catch (error) {
    errorMessage.textContent = error instanceof Error ? error.message : 'Could not log in.'
    errorMessage.hidden = false
  } finally {
    submitButton.disabled = false
  }
})
