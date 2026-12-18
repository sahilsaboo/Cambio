import { useState, type FormEvent } from 'react'
import { ArrowRight, X } from 'lucide-react'
import { ApiError, createRoom } from '../net/api'
import { saveName, savedName, saveSession } from '../net/session'

export type EntryMode = 'create' | 'join'

/**
 * Collects a display name (and a room code when joining). Creating a room
 * happens here; joining is validated when the lobby connects.
 */
export function EntryDialog({
  mode,
  initialCode = '',
  error: initialError = null,
  onClose,
  onEnter,
}: {
  mode: EntryMode
  initialCode?: string
  error?: string | null
  onClose: () => void
  onEnter: (roomCode: string, playerName: string) => void
}) {
  const [name, setName] = useState(savedName)
  const [code, setCode] = useState(initialCode)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(initialError)

  const cleanName = name.trim().replace(/\s+/g, ' ')
  const cleanCode = code.toUpperCase().replace(/[^A-Z]/g, '')
  const valid = cleanName.length >= 1 && cleanName.length <= 32 && (mode === 'create' || cleanCode.length === 4)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!valid || busy) return
    saveName(cleanName)
    if (mode === 'join') {
      onEnter(cleanCode, cleanName)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const session = await createRoom(cleanName)
      saveSession(session.roomCode, { playerName: session.playerName, resumeToken: session.resumeToken })
      onEnter(session.roomCode, session.playerName)
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not create a room. Try again.')
      setBusy(false)
    }
  }

  return (
    <div className="dialog-backdrop" role="presentation" onClick={onClose}>
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="entry-title" onClick={(event) => event.stopPropagation()} onSubmit={submit}>
        <button type="button" className="dialog-close" aria-label="Close" onClick={onClose}><X size={18} /></button>
        <h2 id="entry-title">{mode === 'create' ? 'Create a room' : 'Join a room'}</h2>
        <p>{mode === 'create' ? 'You’ll get a 4-letter code to share with friends.' : 'Enter the 4-letter code from your host.'}</p>

        {mode === 'join' && (
          <label className="field">
            <span>Room code</span>
            <input
              className="field-code"
              value={cleanCode}
              onChange={(event) => setCode(event.target.value)}
              placeholder="ABCD"
              maxLength={4}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              autoFocus={!initialCode}
            />
          </label>
        )}
        <label className="field">
          <span>Your name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="What should friends call you?"
            maxLength={32}
            autoComplete="nickname"
            autoFocus={mode === 'create' || Boolean(initialCode)}
          />
        </label>

        {error && <div className="dialog-error" role="alert">{error}</div>}
        <button className="button button--coral button--large dialog-submit" disabled={!valid || busy}>
          {busy ? 'Creating…' : mode === 'create' ? 'Create room' : 'Join room'} <ArrowRight size={18} />
        </button>
      </form>
    </div>
  )
}
