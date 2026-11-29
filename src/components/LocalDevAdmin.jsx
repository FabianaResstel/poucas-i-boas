// LOCAL HAND CHECK ONLY. Other files use these only behind `import.meta.env.DEV`,
// which is false in `npm run build`, so this whole file is left out of the live site.
// The server still decides: it accepts the local test admin only when its own
// four checks pass (see netlify/lib/local-admin.mjs).
import { useState } from 'react'

const LOCAL_PAGE_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]']

// Inline styles so nothing local-only ends up in the shared CSS file.
const styles = {
  box: { display: 'grid', gap: 6, marginTop: 6, paddingTop: 14, borderTop: '1px dashed #d9cbe7' },
  button: {
    minHeight: 40, padding: '8px 14px', color: '#5b2a8c', background: '#fff7d6',
    border: '1px dashed #c9a227', borderRadius: 22, cursor: 'pointer', font: 'inherit', fontSize: 12, fontWeight: 900,
  },
  note: { color: '#756a80', fontSize: 11 },
  banner: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 22px',
    color: '#5a4300', background: '#fff3c4', borderBottom: '2px solid #c9a227', fontSize: 12,
  },
}

export function isLocalPage(hostname = typeof window === 'undefined' ? '' : window.location.hostname) {
  return LOCAL_PAGE_HOSTNAMES.includes(hostname)
}

export function LocalDevAdminButton({ onEnter, fetchImpl = (...args) => fetch(...args) }) {
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  if (!isLocalPage()) return null

  async function enter() {
    setChecking(true)
    setError('')
    try {
      const response = await fetchImpl('/api/admin/orders', { cache: 'no-store' })
      if (response.ok) {
        onEnter()
        return
      }
      setError('O modo local não está ativo no servidor. Reinicie o Netlify Dev com LOCAL_DEV_ADMIN=true.')
    } catch {
      setError('Não foi possível falar com o servidor local.')
    } finally {
      setChecking(false)
    }
  }

  return (
    <div style={styles.box}>
      <button style={styles.button} type="button" disabled={checking} onClick={enter}>
        {checking ? 'Verificando…' : 'Entrar como administradora local (teste)'}
      </button>
      <small style={styles.note}>Somente no seu computador (localhost). Usa o banco de dados local.</small>
      {error && <p className="owner-access-error" role="alert">{error}</p>}
    </div>
  )
}

export function LocalDevAdminBanner() {
  return (
    <div style={styles.banner} role="status">
      <strong>MODO LOCAL – administradora de teste</strong>
      <span>Somente localhost, banco de dados local. Nada aqui muda o site ao vivo.</span>
    </div>
  )
}
