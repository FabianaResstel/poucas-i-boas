import { policies, storeInfo } from '../content/storeInfo.js'

// Icons are hidden from screen readers unless a label is passed (then they are announced as images).
function iconA11y(label) {
  return label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }
}

function MailIcon({ label }) {
  return (
    <svg {...iconA11y(label)} viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="m4 7 8 6 8-6" />
    </svg>
  )
}

function WhatsAppIcon({ label, size = 20 }) {
  return (
    <svg {...iconA11y(label)} viewBox="0 0 24 24" width={size} height={size} fill="currentColor">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.9 11.9 0 0 0 4.6 4c1.7.7 2.3.8 3.2.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3Z" />
    </svg>
  )
}

function InstagramIcon({ size = 20 }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

function CardIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M2.5 10h19M6 15h4" />
    </svg>
  )
}

function openInSameTab(event) {
  // Let ctrl/cmd/middle clicks open a new tab as usual.
  return !(event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
}

function SiteFooter({ info = storeInfo, onOpenPolicy = () => {}, onOpenAbout = () => {} }) {
  const year = new Date().getFullYear()

  return (
    <footer className="site-footer">
      <div className="footer-columns">
        <section className="footer-column footer-brand" aria-labelledby="footer-brand-title">
          <h2 id="footer-brand-title" className="footer-title">{info.name}</h2>
          <p className="footer-tagline">{info.tagline}</p>
          <ul className="footer-contact">
            <li>
              <a href={info.whatsapp.url} target="_blank" rel="noopener noreferrer">
                <WhatsAppIcon label="WhatsApp" size={18} />
                <span>{info.whatsapp.display}</span>
              </a>
            </li>
            <li>
              <a href={`mailto:${info.email}`}>
                <MailIcon label="E-mail" />
                <span>{info.email}</span>
              </a>
            </li>
          </ul>
        </section>

        <nav className="footer-column" aria-labelledby="footer-institutional-title">
          <h2 id="footer-institutional-title" className="footer-title">Institucional</h2>
          <ul className="footer-links">
            <li>
              <a
                href="/"
                onClick={(event) => {
                  if (!openInSameTab(event)) return
                  event.preventDefault()
                  onOpenAbout()
                }}
              >
                Sobre mim
              </a>
            </li>
            {policies.map((policy) => (
              <li key={policy.slug}>
                <a
                  href={policy.path}
                  onClick={(event) => {
                    if (!openInSameTab(event)) return
                    event.preventDefault()
                    onOpenPolicy(policy)
                  }}
                >
                  {policy.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <section className="footer-column" aria-labelledby="footer-payments-title">
          <h2 id="footer-payments-title" className="footer-title">Formas de pagamento</h2>
          <ul className="footer-payments">
            <li className="payment-card"><img className="payment-logo" src="/pix-logo.svg" alt="Pix" width="22" height="22" /><span>{info.payments.pix}</span></li>
            {info.cardEnabled && (
              <li className="payment-card"><CardIcon /><span>{info.payments.card}</span></li>
            )}
          </ul>
        </section>

        <section className="footer-column footer-social-column" aria-labelledby="footer-social-title">
          <h2 id="footer-social-title" className="footer-title">Redes sociais</h2>
          <div className="footer-social">
            <a
              className="footer-icon-button"
              href={info.whatsapp.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Fale com a ${info.name} pelo WhatsApp`}
            >
              <WhatsAppIcon />
            </a>
            <a
              className="footer-icon-button"
              href={info.instagram.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Instagram ${info.instagram.handle}`}
            >
              <InstagramIcon />
            </a>
          </div>
          <a className="footer-follow" href={info.instagram.url} target="_blank" rel="noopener noreferrer">
            <InstagramIcon size={18} />
            Siga no Instagram
          </a>
        </section>
      </div>

      <div className="footer-bottom">
        <p>
          © {year} · {info.name} · {info.address}
        </p>
        <p>
          Site desenvolvido por{' '}
          <a href={info.developer.url} target="_blank" rel="noopener noreferrer">{info.developer.name}</a>
        </p>
      </div>
    </footer>
  )
}

export default SiteFooter
