import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Copy, KeyRound, Plus } from 'lucide-react'
import { ApiError } from '../../../api/client'
import { env } from '../../../lib/env'
import {
  MAX_ACTIVE_API_KEYS,
  merchantApiKeysApi,
  type CreatedMerchantApiKey,
  type MerchantApiKey,
} from '../api/merchant-api-keys.api'
import styles from './MerchantApiKeysCard.module.css'

function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString() : 'Never'
}

/** Example the merchant's developer can run to book a delivery with the new key. */
function exampleRequest(apiKey: string): string {
  return [
    `curl -X POST ${env.apiBaseUrl}/merchant-api/orders \\`,
    `  -H "X-API-Key: ${apiKey}" \\`,
    `  -H "Idempotency-Key: <unique id per order>" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"merchantOrderRef":"ORDER-1001","recipientName":"Nimal Perera",`,
    `       "recipientPhone":"+94 77 123 4567","pickupAddress":"12 Galle Road, Colombo 03",`,
    `       "dropoffAddress":"45 Peradeniya Road, Kandy","weightKg":1.5,"size":"SMALL"}'`,
  ].join('\n')
}

/**
 * API keys for the merchant's own system (Store connections page). A key lets
 * the store create deliveries through the merchant API; it is shown once.
 * API: /merchant/api-keys (apps/api merchant-integration).
 */
export function MerchantApiKeysCard() {
  const [keys, setKeys] = useState<MerchantApiKey[] | null>(null)
  const [name, setName] = useState('')
  const [created, setCreated] = useState<CreatedMerchantApiKey | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null)

  const [reloadCount, setReloadCount] = useState(0)
  const reload = useCallback(() => setReloadCount((n) => n + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    merchantApiKeysApi
      .list(controller.signal)
      .then(setKeys)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setMessage({ kind: 'error', text: errorText(error) })
      })
    return () => controller.abort()
  }, [reloadCount])

  const activeCount = keys?.filter((key) => !key.revokedAt).length ?? 0
  const limitReached = activeCount >= MAX_ACTIVE_API_KEYS

  const create = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    setCopied(false)
    try {
      const key = await merchantApiKeysApi.create(name.trim())
      setCreated(key)
      setName('')
      reload()
    } catch (error) {
      setMessage({ kind: 'error', text: errorText(error) })
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (key: MerchantApiKey) => {
    setBusy(true)
    setMessage(null)
    try {
      await merchantApiKeysApi.revoke(key.id)
      setConfirmingId(null)
      if (created?.id === key.id) setCreated(null)
      setMessage({ kind: 'success', text: `"${key.name}" was revoked. Requests using it are now refused.` })
      reload()
    } catch (error) {
      setMessage({ kind: 'error', text: errorText(error) })
    } finally {
      setBusy(false)
    }
  }

  const copyKey = async () => {
    if (!created) return
    try {
      await navigator.clipboard.writeText(created.apiKey)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section className={styles.card} aria-labelledby="api-keys-title">
      <div className={styles.heading}>
        <h2 id="api-keys-title">
          <KeyRound aria-hidden="true" size={18} /> API keys
        </h2>
        {keys && (
          <span className={styles.count}>
            {activeCount} of {MAX_ACTIVE_API_KEYS} active
          </span>
        )}
      </div>
      <p className={styles.hint}>
        Your store's system sends a key in the <code>X-API-Key</code> header to create deliveries through{' '}
        <code>POST /merchant-api/orders</code>. Keep keys on your server, never in a browser or app.
      </p>

      {message && (
        <p className={message.kind === 'error' ? styles.error : styles.success} role={message.kind === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}

      <form className={styles.form} onSubmit={create}>
        <label htmlFor="api-key-name">Key name</label>
        <div className={styles.row}>
          <input
            id="api-key-name"
            required
            maxLength={60}
            placeholder="e.g. Online store"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy || !keys || limitReached}
          />
          <button type="submit" className={styles.primary} disabled={busy || !keys || limitReached || !name.trim()}>
            <Plus aria-hidden="true" size={16} /> Create key
          </button>
        </div>
        {limitReached && (
          <p className={styles.hint}>You have {MAX_ACTIVE_API_KEYS} active keys. Revoke one to create another.</p>
        )}
      </form>

      {created && (
        <div className={styles.secret} role="alert">
          <p>
            <strong>Your new API key "{created.name}"</strong> — copy it now, it will not be shown again.
          </p>
          <div className={styles.row}>
            <code className={styles.key}>{created.apiKey}</code>
            <button type="button" className={styles.secondary} onClick={() => void copyKey()}>
              <Copy aria-hidden="true" size={16} /> {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p>Try it from your server:</p>
          <pre className={styles.example}>{exampleRequest(created.apiKey)}</pre>
          <div className={styles.row}>
            <button type="button" className={styles.secondary} onClick={() => setCreated(null)}>
              I have saved it
            </button>
          </div>
        </div>
      )}

      {keys && keys.length > 0 && (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Key</th>
                <th scope="col">Created</th>
                <th scope="col">Last used</th>
                <th scope="col">Status</th>
                <th scope="col" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {keys.map((key) => (
                <tr key={key.id} className={key.revokedAt ? styles.revoked : undefined}>
                  <td>{key.name}</td>
                  <td>
                    <code>{key.keyPrefix}…</code>
                  </td>
                  <td>{formatDate(key.createdAt)}</td>
                  <td>{formatDate(key.lastUsedAt)}</td>
                  <td>{key.revokedAt ? 'Revoked' : <span className={styles.active}>Active</span>}</td>
                  <td className={styles.cellActions}>
                    {!key.revokedAt &&
                      (confirmingId === key.id ? (
                        <div className={styles.row}>
                          <button
                            type="button"
                            className={`${styles.danger} ${styles.small}`}
                            onClick={() => void revoke(key)}
                            disabled={busy}
                          >
                            Revoke now
                          </button>
                          <button
                            type="button"
                            className={`${styles.secondary} ${styles.small}`}
                            onClick={() => setConfirmingId(null)}
                            disabled={busy}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className={`${styles.danger} ${styles.small}`}
                          onClick={() => setConfirmingId(key.id)}
                          disabled={busy}
                          aria-label={`Revoke ${key.name}`}
                        >
                          Revoke
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {keys && keys.length === 0 && !created && (
        <p className={styles.hint}>No API keys yet. Create one for each system that sends you orders.</p>
      )}
    </section>
  )
}
