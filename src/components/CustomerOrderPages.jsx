import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { cancelCustomerCardOrder, customerOrderUrl, fetchCustomerOrder, getCustomerOrder, readAccessTokenFromUrl, saveCustomerOrder } from '../data/customer-orders.js'

const paymentApiUrl = import.meta.env.DEV
  ? 'http://localhost:8787'
  : 'https://poucas-i-boas-api.poucaseboaswebsite.workers.dev'

function money(cents) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
}

function useOrderCredential(orderId) {
  const [credential, setCredential] = useState(() => {
    const stored = getCustomerOrder(orderId)
    const accessToken = readAccessTokenFromUrl()
    if (accessToken) {
      try { saveCustomerOrder(orderId, accessToken, stored?.details ?? null) } catch { /* storage may be disabled */ }
      return { accessToken, details: stored?.details ?? null }
    }
    return stored
  })
  return credential
}

function OrderStatus({ order }) {
  if (!order) return null
  const labels = {
    aguardando_pix: 'Aguardando confirmação do Pix',
    aguardando_cartao: 'Aguardando pagamento com cartão',
    aguardando_link_cartao: 'Aguardando pagamento pelo link do cartão',
    pago: 'Pagamento confirmado',
    expirado: 'Prazo de pagamento encerrado',
    cancelado: 'Pedido cancelado',
  }
  return (
    <div className="customer-order-status" role="status">
      <span>Status do pagamento</span>
      <strong>{labels[order.paymentStatus] || order.paymentStatus}</strong>
      <span>Status do pedido</span>
      <strong>{order.orderStatus}</strong>
    </div>
  )
}

function pixSource(order, details) {
  // Prefer the Worker's latest instructions; fall back to the copy saved when the order was created.
  if (order?.pix?.brCode) return order
  if (details?.pix?.brCode) return details
  return null
}

export function PixInstructions({ order }) {
  const [qrCode, setQrCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [qrError, setQrError] = useState('')
  const pix = order?.pix
  const payload = pix?.brCode ?? ''

  useEffect(() => {
    if (!payload) return undefined
    let active = true
    QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', margin: 2, width: 256 })
      .then((dataUrl) => { if (active) setQrCode(dataUrl) })
      .catch(() => { if (active) setQrError('Não foi possível gerar o QR Code. Use o Pix copia e cola.') })
    return () => { active = false }
  }, [payload])

  async function copyPixCode() {
    try {
      await navigator.clipboard.writeText(payload)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  if (!pix || !payload) return <p className="checkout-form-error">As instruções do Pix não estão disponíveis agora. Tente atualizar a página em instantes.</p>
  const whatsapp = pix.whatsappUrl

  return (
    <div className="pix-instructions">
      <p className="pix-pay-window">Pague em até 2 horas</p>
      <p>A bolsa fica reservada por até 24 horas, enquanto a vendedora confirma o pagamento.</p>
      <p>Pedido <strong>{order.orderNumber}</strong></p>
      {qrCode && <img className="pix-qr-image" src={qrCode} alt="QR Code Pix com o valor exato deste pedido" />}
      {qrError && <p className="checkout-form-error" role="alert">{qrError}</p>}
      <p><strong>Chave Pix:</strong> <span className="pix-key-value">{pix.key}</span></p>
      <label className="checkout-field pix-copy-field">
        Pix copia e cola
        <textarea readOnly value={payload} rows={4} onFocus={(event) => event.target.select()} />
      </label>
      <button className="primary-action" type="button" onClick={copyPixCode}>{copied ? 'Código copiado' : 'Copiar Pix copia e cola'}</button>
      <p className="checkout-total checkout-order-total"><span>Total com desconto</span><strong>{money(order.totalCents)}</strong></p>
      <p className="checkout-total"><span>Desconto nas bolsas</span><strong>−{money(order.pixDiscountCents)}</strong></p>
      <p className="checkout-shipping-note"><span>Frete integral</span><strong>{money(order.shippingAmountCents)}</strong></p>
      <a className="primary-action pix-whatsapp-button" href={whatsapp} target="_blank" rel="noopener noreferrer">Já paguei: enviar comprovante no WhatsApp</a>
    </div>
  )
}

// 5K: card link waiting box. Never shows Pix data (no key, QR, copy-and-paste code or discount).
// The customer's phone is never shown or stored here ("para o WhatsApp informado no pedido").
export function CardLinkInstructions({ order }) {
  if (!order) return null
  const helpUrl = order.cardLink?.whatsappUrl
  return (
    <div className="card-link-instructions">
      <p><strong>Pedido {order.orderNumber} recebido!</strong></p>
      <p>Você escolheu <strong>Cartão em até 3x sem juros</strong>.</p>
      <p>Em breve vamos enviar o <strong>link de pagamento seguro (PagBank ou Ton)</strong> para o WhatsApp informado no pedido. Você pode parcelar em até 3x sem juros.</p>
      <p><strong>Valor total: {money(order.totalCents)}</strong> (bolsas + frete)</p>
      {/* 5K-4b: the WhatsApp button is the main step (same link and message as before). */}
      {helpUrl && (
        <a className="primary-action pix-whatsapp-button" href={helpUrl} target="_blank" rel="noopener noreferrer">Receber o link de pagamento pelo WhatsApp</a>
      )}
      <p>Pague em até 24 horas depois de receber o link.</p>
      <p>Sua bolsa fica reservada por até <strong>24 horas</strong> enquanto você conclui o pagamento.</p>
      <p>Depois que o pagamento for aprovado, confirmamos o seu pedido e começamos a preparar o envio.</p>
    </div>
  )
}

function cardLinkSource(order, details) {
  // Prefer the Worker's latest help link; fall back to the copy saved when the order was created.
  if (order?.cardLink?.whatsappUrl) return order
  if (details?.cardLink?.whatsappUrl) return { ...order, cardLink: details.cardLink }
  return order
}

function usePolledOrder(orderId, accessToken, enabled = true) {
  const [order, setOrder] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!orderId || !accessToken || !enabled) return undefined
    let active = true
    let interval
    async function refresh() {
      try {
        const next = await fetchCustomerOrder(orderId, accessToken, { apiUrl: paymentApiUrl })
        if (active) { setOrder(next); setError('') }
      } catch (failure) {
        if (active) setError(failure.message || 'Não foi possível consultar o pedido agora.')
      }
    }
    refresh()
    interval = window.setInterval(refresh, 8000)
    return () => { active = false; window.clearInterval(interval) }
  }, [orderId, accessToken, enabled])
  return { order, error }
}

// Order summary on /pedido. "Desconto nas bolsas" only when there is a discount (Pix only).
export function OrderSummary({ order }) {
  if (!order) return null
  return (
    <div className="customer-order-summary">
      <h2>Resumo do pedido</h2>
      {(order.items ?? []).map((item, index) => <p key={`${item.name}-${index}`}>{item.name} <strong>{money(item.unitPriceCents)}</strong></p>)}
      {order.pixDiscountCents > 0 && <p>Desconto nas bolsas <strong>−{money(order.pixDiscountCents)}</strong></p>}
      <p>Frete <strong>{money(order.shippingAmountCents)}</strong></p>
      <p className="checkout-order-total">Total <strong>{money(order.totalCents)}</strong></p>
    </div>
  )
}

export function CustomerOrderPage({ orderId, onShop }) {
  const credential = useOrderCredential(orderId)
  const { order, error } = usePolledOrder(orderId, credential?.accessToken)
  const details = credential?.details
  if (!credential?.accessToken) return <CustomerPageShell title="Acompanhar pedido"><p>Use o link de acompanhamento que recebeu ao finalizar o pedido.</p></CustomerPageShell>
  return (
    <CustomerPageShell title={order?.orderNumber ? `Pedido ${order.orderNumber}` : 'Acompanhar pedido'} onShop={onShop}>
      {error && <p className="checkout-form-error" role="alert">{error}</p>}
      {!order && !error && <p role="status">Carregando o pedido…</p>}
      <OrderStatus order={order} />
      <OrderSummary order={order} />
      {order?.paymentMethod === 'pix' && order.paymentStatus === 'aguardando_pix' && <PixInstructions order={pixSource(order, details)} />}
      {order?.paymentMethod === 'card_link' && order.paymentStatus === 'aguardando_link_cartao' && <CardLinkInstructions order={cardLinkSource(order, details)} />}
      <button className="checkout-continue-link" type="button" onClick={onShop}>Voltar para a loja</button>
    </CustomerPageShell>
  )
}

// Returning from Stripe proves nothing: only the webhook-confirmed status "pago" says paid.
export function PaymentSuccessMessage({ order }) {
  return order?.paymentStatus === 'pago'
    ? <p role="status">Pagamento confirmado. Obrigada pela sua compra!</p>
    : <p role="status">Estamos aguardando a confirmação segura do pagamento. Você pode voltar a esta página para acompanhar o pedido.</p>
}

export function PaymentSuccessPage({ orderId, onShop }) {
  const credential = useOrderCredential(orderId)
  const { order, error } = usePolledOrder(orderId, credential?.accessToken)
  return (
    <CustomerPageShell title="Confirmando pagamento…" onShop={onShop}>
      {error && <p className="checkout-form-error" role="alert">{error}</p>}
      <PaymentSuccessMessage order={order} />
      <OrderStatus order={order} />
      {order && <a className="checkout-continue-link" href={customerOrderUrl(order.orderId, credential.accessToken)}>Acompanhar pedido</a>}
      <button className="checkout-continue-link" type="button" onClick={onShop}>Voltar para a loja</button>
    </CustomerPageShell>
  )
}

export function PaymentCancelPage({ orderId, onRetry, onShop }) {
  const credential = useOrderCredential(orderId)
  const [state, setState] = useState('loading')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!credential?.accessToken || !orderId) {
      setState('missing')
      return undefined
    }
    let active = true
    cancelCustomerCardOrder(orderId, credential.accessToken, { apiUrl: paymentApiUrl })
      .then((result) => { if (active) setState(result.paymentStatus) })
      .catch((failure) => {
        if (active) { setError(failure.message || 'Não foi possível verificar o pagamento agora.'); setState('error') }
      })
    return () => { active = false }
  }, [credential?.accessToken, orderId])
  return (
    <CustomerPageShell title={state === 'pago' ? 'Pagamento confirmado' : 'Pagamento não concluído'} onShop={onShop}>
      {state === 'loading' && <p role="status">Verificando a sessão de pagamento…</p>}
      {state === 'pago' && <p role="status">O pagamento foi confirmado.</p>}
      {state === 'confirmando_pagamento' && <p role="status">Estamos confirmando o pagamento. Não tente pagar novamente enquanto verificamos.</p>}
      {state === 'cancelado' && <p role="status">A sessão foi encerrada. Sua reserva continua no prazo normal e você pode tentar novamente.</p>}
      {state === 'expirado' && <p role="status">O prazo desta sessão terminou. Volte ao carrinho para conferir a disponibilidade.</p>}
      {state === 'error' && <p className="checkout-form-error" role="alert">{error}</p>}
      {state === 'missing' && <p className="checkout-form-error" role="alert">Não encontramos o acesso deste pedido neste navegador.</p>}
      {state === 'cancelado' && <button className="primary-action" type="button" onClick={onRetry}>Tentar novamente</button>}
      <button className="checkout-continue-link" type="button" onClick={onShop}>Voltar para a loja</button>
    </CustomerPageShell>
  )
}

function CustomerPageShell({ title, children, onShop }) {
  return (
    <section className="checkout-page customer-order-page" aria-labelledby="customer-order-title">
      <p className="dialog-eyebrow">Poucas boas bolsas</p>
      <h1 id="customer-order-title">{title}</h1>
      {children}
      {onShop && <button className="checkout-continue-link" type="button" onClick={onShop}>Continuar comprando</button>}
    </section>
  )
}
