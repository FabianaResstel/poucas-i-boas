import { useEffect, useState } from 'react'
import { formatPrice } from '../data/products.js'
import {
  allowedActions,
  amountForLink,
  cancelOrder,
  confirmPayment,
  countByPaymentStatus,
  formatAddress,
  formatCents,
  loadOrders,
  markProductSold,
  minCentsToField,
  minFieldToCents,
  needsAttention,
  paymentMethodLabel,
  paymentStatusLabel,
  productSavePlan,
  reservationExpired,
  setFulfillment,
  shippingLabel,
} from '../data/admin-orders.js'
import { buildCardLinkSendUrl } from '../data/card-link.js'
import { LocalDevAdminBanner } from './LocalDevAdmin.jsx'
import './owner-dashboard.css'

function formatDate(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' })
}

function customerWhatsappUrl(order) {
  try {
    return buildCardLinkSendUrl({
      customerPhone: order.customerPhone,
      customerName: order.customerName,
      orderNumber: order.orderNumber,
      totalCents: order.totalCents,
    })
  } catch {
    return ''
  }
}

// 5K: card link box (value for the PagBank/Ton link, copy, WhatsApp to the customer, reservation end).
function CardLinkPanel({ order, now }) {
  const [copied, setCopied] = useState(false)
  const whatsappUrl = customerWhatsappUrl(order)
  const reservedUntil = formatDate(order.reservationExpiresAt)

  async function copyValue() {
    try {
      await navigator.clipboard.writeText(amountForLink(order.totalCents))
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="owner-card-link">
      {reservationExpired(order, now) && (
        <p className="owner-warning" role="alert">Reserva expirada — confira se a bolsa ainda está disponível antes de enviar o link.</p>
      )}
      <p className="owner-card-link-value">
        <small>Valor para o link</small>
        <strong>{formatCents(order.totalCents)}</strong>
        <span>bolsas {formatCents(order.bagsSubtotalCents)} + frete {formatCents(order.shippingAmountCents)}</span>
      </p>
      {reservedUntil && <p className="owner-muted-note">Reservada até {reservedUntil}</p>}
      <div className="owner-order-actions">
        <button className="owner-secondary-button" type="button" onClick={copyValue}>{copied ? 'Valor copiado' : 'Copiar valor'}</button>
        {whatsappUrl && (
          <a className="owner-secondary-button" href={whatsappUrl} target="_blank" rel="noopener noreferrer">Abrir WhatsApp da cliente</a>
        )}
      </div>
    </div>
  )
}

// One order on the Pedidos page. Exported for the React tests.
export function OrderCard({ order, busy = false, now = Date.now(), onConfirmPayment, onCancel, onFulfillment }) {
  const actions = allowedActions(order)
  const items = Array.isArray(order.items) ? order.items : []
  const address = formatAddress(order.shippingAddress)
  const statusClass = `owner-pay-status is-${order.paymentStatus}`
  const canConfirm = actions.confirmPix || actions.confirmCardLink
  let confirmLabel = ''
  if (actions.confirmPix) confirmLabel = actions.latePix ? 'Confirmar Pix (atrasado)' : 'Confirmar Pix'
  if (actions.confirmCardLink) confirmLabel = actions.lateCardLink ? 'Confirmar pagamento (atrasado)' : 'Confirmar pagamento'
  return (
    <article className="owner-panel owner-order" data-order-id={order.id}>
      <div className="owner-order-heading">
        <div>
          <span className="owner-order-number">{order.orderNumber}{order.createdAt && <> · {formatDate(order.createdAt)}</>}</span>
          <h2>{order.customerName}</h2>
          <small>Forma de pagamento: {paymentMethodLabel(order.paymentMethod)} · Envio: {shippingLabel(order.shippingOption)}</small>
        </div>
        <strong>{formatCents(order.totalCents)}</strong>
      </div>

      <ul className="owner-order-items">
        {items.map((item) => (
          <li className="owner-order-product" key={item.productId}>
            <span>{item.name}</span><b>{formatCents(item.unitPriceCents)}</b>
          </li>
        ))}
      </ul>

      <dl className="owner-order-totals">
        <div><dt>Bolsas</dt><dd>{formatCents(order.bagsSubtotalCents)}</dd></div>
        {order.pixDiscountCents > 0 && <div><dt>Desconto Pix</dt><dd>− {formatCents(order.pixDiscountCents)}</dd></div>}
        <div><dt>Frete ({shippingLabel(order.shippingOption)})</dt><dd>{formatCents(order.shippingAmountCents)}</dd></div>
        <div className="is-total"><dt>Total</dt><dd>{formatCents(order.totalCents)}</dd></div>
      </dl>

      <div className="owner-order-customer">
        <small>Cliente</small>
        <span>{order.customerEmail}{order.customerPhone && <> · {order.customerPhone}</>}</span>
        {address && <span>{address}</span>}
      </div>

      {actions.confirmCardLink && <CardLinkPanel order={order} now={now} />}

      <div className="owner-order-bottom">
        <span><small>Pagamento</small><strong className={statusClass}>{paymentStatusLabel(order.paymentStatus)}</strong></span>
        {(canConfirm || actions.cancel) && (
          <div className="owner-order-actions">
            {canConfirm && (
              <button className="owner-primary-button" type="button" disabled={busy} onClick={() => onConfirmPayment?.(order)}>
                {confirmLabel}
              </button>
            )}
            {actions.cancel && (
              <button className="owner-secondary-button" type="button" disabled={busy} onClick={() => onCancel?.(order)}>
                Cancelar pedido
              </button>
            )}
          </div>
        )}
        <label>Status do pedido
          <select
            value={order.orderStatus}
            disabled={busy || !actions.canChangeFulfillment}
            onChange={(event) => onFulfillment?.(order, event.target.value)}
          >
            {actions.fulfillmentChoices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
          </select>
        </label>
      </div>
      {!actions.canChangeFulfillment && order.paymentStatus === 'aguardando_cartao' && (
        <p className="owner-muted-note">Pagamento por cartão em andamento. O status muda sozinho quando o cartão for confirmado ou expirar.</p>
      )}
    </article>
  )
}

// Configurações → minimum order value for "Cartão em até 3x". Exported for the React tests.
export function CardLinkMinSetting({ value, onChange }) {
  return (
    <>
      <h2>Cartão em até 3x sem juros</h2>
      <div className="owner-form-grid">
        <label>Valor mínimo para cartão em 3x (R$)<input type="number" min="0" step="0.01" value={value} onChange={(event) => onChange?.(event.target.value)} /></label>
        <span className="owner-settings-hint">0 = sem valor mínimo. Vale para bolsas + frete.</span>
      </div>
    </>
  )
}

// "Precisa de atenção" on the overview. Exported for the React tests.
export function AttentionList({ orders, ordersError = '', onOpenOrders }) {
  const waiting = needsAttention(orders)
  return (
    <>
      {ordersError ? (
        <div className="owner-task">
          <span className="owner-task-dot" aria-hidden="true">•</span>
          <span><strong>Pedidos indisponíveis</strong><small>{ordersError}</small></span>
        </div>
      ) : waiting.length ? waiting.map((order) => (
        <div className="owner-task" key={order.id}>
          <span className="owner-task-dot" aria-hidden="true">•</span>
          {order.paymentStatus === 'aguardando_link_cartao' ? (
            <span><strong>{order.orderNumber} · Aguardando cartão (link)</strong><small>{order.customerName} · {formatCents(order.totalCents)}. Envie o link de pagamento e confirme quando for aprovado.</small></span>
          ) : (
            <span><strong>{order.orderNumber} · Aguardando Pix</strong><small>{order.customerName} · {formatCents(order.totalCents)}. Confira o comprovante e confirme o Pix.</small></span>
          )}
        </div>
      )) : (
        <div className="owner-task">
          <span className="owner-task-dot" aria-hidden="true">•</span>
          <span><strong>Nenhum pedido para revisar</strong><small>Pedidos aguardando Pix ou cartão (link) aparecem aqui.</small></span>
        </div>
      )}
      <button type="button" className="owner-text-button owner-task-link" onClick={onOpenOrders}>Abrir pedidos</button>
    </>
  )
}

const sections = [
  { id: 'overview', label: 'Visão geral', icon: '⌂' },
  { id: 'products', label: 'Bolsas', icon: '♡' },
  { id: 'orders', label: 'Pedidos', icon: '▤' },
  { id: 'settings', label: 'Configurações', icon: '⚙' },
]

function blankProduct() {
  return {
    id: '',
    name: '',
    price: '',
    description: '',
    materials: [],
    weightGrams: '',
    image: '',
    imageAlt: '',
    status: 'available',
    rotation: '0deg',
    media: { images: [], video: null },
  }
}

async function uploadProductMedia(file, productId) {
  const form = new FormData()
  form.append('file', file)
  form.append('productId', productId)

  const response = await fetch('/api/media-upload', { method: 'POST', body: form })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'Não foi possível enviar o arquivo.')
  return result.url
}

function getProductMediaKey(src) {
  try {
    const url = new URL(src, window.location.origin)
    return url.pathname === '/api/media' ? url.searchParams.get('key') : null
  } catch {
    return null
  }
}

function stageMediaRemoval(src, setPendingFiles) {
  const key = getProductMediaKey(src)
  if (key) {
    setPendingFiles((current) => ({ ...current, removedKeys: [...new Set([...current.removedKeys, key])] }))
  }
}

async function deleteProductMedia(key, productId) {
  const response = await fetch('/api/media', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, productId }),
  })
  if (!response.ok) {
    const result = await response.json()
    throw new Error(result.error || 'Não foi possível remover um arquivo antigo.')
  }
}

function OwnerDashboard({ onSignOut, localMode = false }) {
  const [section, setSection] = useState('overview')
  const [products, setProducts] = useState([])
  const [orders, setOrders] = useState([])
  const [settings, setSettings] = useState(null)
  // 5K: "Valor mínimo para cartão em 3x" typed in reais (saved as centavos).
  const [cardLinkMinText, setCardLinkMinText] = useState('0')
  const [editor, setEditor] = useState(null)
  const [materialText, setMaterialText] = useState('')
  const [notice, setNotice] = useState('')
  const [pendingFiles, setPendingFiles] = useState({ mainImage: null, gallery: [], video: null, removedKeys: [] })
  const [isSavingProduct, setIsSavingProduct] = useState(false)
  const [dataStatus, setDataStatus] = useState('loading')
  const [dataError, setDataError] = useState('')
  const [ordersError, setOrdersError] = useState('')
  // Only one order/product request at a time; buttons are disabled while it runs.
  const [pendingAction, setPendingAction] = useState(null)

  async function fetchProducts() {
    const response = await fetch('/api/products', { cache: 'no-store' })
    if (!response.ok) throw new Error('Não foi possível carregar os dados da loja.')
    return response.json()
  }

  async function fetchOrdersSafely() {
    try {
      const savedOrders = await loadOrders()
      setOrders(savedOrders)
      setOrdersError('')
    } catch (error) {
      setOrdersError(error.message || 'Não foi possível carregar os pedidos.')
    }
  }

  async function loadDashboardData() {
    setDataStatus('loading')
    setDataError('')
    try {
      const [savedProducts, settingsResponse] = await Promise.all([
        fetchProducts(),
        fetch('/api/settings'),
        fetchOrdersSafely(),
      ])
      if (!settingsResponse.ok) throw new Error('Não foi possível carregar os dados da loja.')
      const savedSettings = await settingsResponse.json()
      setProducts(savedProducts)
      setSettings(savedSettings)
      setCardLinkMinText(minCentsToField(savedSettings.cardLinkMinCents))
      setDataStatus('ready')
    } catch (error) {
      setDataError(error.message || 'Não foi possível conectar ao banco de dados.')
      setDataStatus('error')
    }
  }

  // After a Pix confirm/cancel or mark-sold, bag and order statuses both change.
  async function reloadProductsAndOrders() {
    try {
      const [savedProducts] = await Promise.all([fetchProducts(), fetchOrdersSafely()])
      setProducts(savedProducts)
    } catch {
      // The action itself worked; a failed refresh is fixed by reloading the page.
    }
  }

  useEffect(() => {
    loadDashboardData()
  }, [])

  const availableCount = products.filter((product) => product.status === 'available').length
  const soldCount = products.filter((product) => product.status === 'sold').length
  const pendingPixCount = countByPaymentStatus(orders, 'aguardando_pix')
  const pendingCardLinkCount = countByPaymentStatus(orders, 'aguardando_link_cartao')

  async function runAction(key, work) {
    if (pendingAction) return
    setPendingAction(key)
    setNotice('')
    try {
      await work()
    } catch (error) {
      setNotice(error.message || 'Não foi possível concluir a ação. Tente novamente.')
    } finally {
      setPendingAction(null)
    }
  }

  // Pix and card link both use the shared `confirm_payment` action.
  function handleConfirmPayment(order) {
    const actions = allowedActions(order)
    const total = formatCents(order.totalCents)
    let question
    if (actions.confirmCardLink) {
      question = actions.lateCardLink
        ? `A reserva do pedido ${order.orderNumber} já venceu. Confirmar o pagamento mesmo assim? Só confirme se o pagamento de ${total} pelo link do cartão foi aprovado.`
        : `Confirmar que o pagamento de ${total} do pedido ${order.orderNumber} pelo link do cartão foi aprovado?`
    } else {
      question = actions.latePix
        ? `O prazo do Pix do pedido ${order.orderNumber} já venceu. Confirmar o pagamento mesmo assim? Só confirme se o Pix de ${total} chegou na sua conta.`
        : `Confirmar que o Pix de ${total} do pedido ${order.orderNumber} chegou na sua conta?`
    }
    if (!window.confirm(question)) return
    runAction(`order:${order.id}`, async () => {
      await confirmPayment(order.id)
      await reloadProductsAndOrders()
      setNotice(actions.confirmCardLink
        ? `Pagamento do pedido ${order.orderNumber} confirmado. A bolsa foi marcada como vendida.`
        : `Pix do pedido ${order.orderNumber} confirmado. A bolsa foi marcada como vendida.`)
    })
  }

  function handleCancelOrder(order) {
    if (!window.confirm(`Cancelar o pedido ${order.orderNumber}? A bolsa volta a ficar disponível na loja.`)) return
    runAction(`order:${order.id}`, async () => {
      await cancelOrder(order.id)
      await reloadProductsAndOrders()
      setNotice(`Pedido ${order.orderNumber} cancelado.`)
    })
  }

  function handleFulfillment(order, orderStatus) {
    if (orderStatus === order.orderStatus) return
    runAction(`order:${order.id}`, async () => {
      const result = await setFulfillment(order.id, orderStatus)
      if (result?.order) {
        setOrders((current) => current.map((item) => item.id === order.id ? { ...item, ...result.order } : item))
      }
      setNotice(`Pedido ${order.orderNumber}: status salvo como "${orderStatus}".`)
    })
  }

  function openEditor(product) {
    clearPendingFiles()
    setEditor(product ? { ...product, media: { ...product.media, images: [...product.media.images] } } : blankProduct())
    setMaterialText(product?.materials.join(', ') ?? '')
    setNotice('')
  }

  function clearPendingFiles() {
    if (pendingFiles.mainImage && editor?.image?.startsWith('blob:')) URL.revokeObjectURL(editor.image)
    pendingFiles.gallery.forEach((item) => URL.revokeObjectURL(item.previewUrl))
    if (pendingFiles.video && editor?.media?.video?.startsWith('blob:')) URL.revokeObjectURL(editor.media.video)
    setPendingFiles({ mainImage: null, gallery: [], video: null, removedKeys: [] })
  }

  function cancelEditor() {
    clearPendingFiles()
    setEditor(null)
  }

  function updateEditor(field, value) {
    setEditor((current) => ({ ...current, [field]: value }))
  }

  async function saveProduct(event) {
    event.preventDefault()
    if (!editor.name.trim() || !editor.price || !editor.image) {
      setNotice('Preencha o nome, o preço e escolha uma foto principal.')
      return
    }
    setIsSavingProduct(true)
    setNotice('')
    try {
      const productId = editor.id || crypto.randomUUID()
      const imagePath = pendingFiles.mainImage
        ? await uploadProductMedia(pendingFiles.mainImage, productId)
        : editor.image
      const savedImages = editor.media.images.filter((image) => !image.src.startsWith('blob:'))
      for (const pendingImage of pendingFiles.gallery) {
        const src = await uploadProductMedia(pendingImage.file, productId)
        savedImages.push({ src, label: pendingImage.file.name })
      }
      const videoPath = pendingFiles.video
        ? await uploadProductMedia(pendingFiles.video, productId)
        : editor.media.video
      const product = {
        ...editor,
        id: productId,
        name: editor.name.trim(),
        price: Number(editor.price),
        materials: materialText.split(',').map((item) => item.trim()).filter(Boolean),
        image: imagePath,
        imageAlt: editor.name.trim(),
        media: { images: savedImages, video: videoPath },
      }
      const previousStatus = editor.id
        ? products.find((item) => item.id === editor.id)?.status ?? 'available'
        : 'available'
      const plan = productSavePlan(product, previousStatus)
      const response = await fetch('/api/products', {
        method: editor.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(plan.body),
      })
      const saved = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(saved.error || 'Não foi possível salvar a bolsa.')
      let markSoldError = ''
      if (plan.thenMarkSold) {
        try {
          await markProductSold(productId)
          saved.status = 'sold'
        } catch (error) {
          markSoldError = error.message
        }
      }
      let cleanupFailed = false
      for (const key of pendingFiles.removedKeys) {
        try {
          await deleteProductMedia(key, productId)
        } catch (error) {
          cleanupFailed = true
          console.error(error)
        }
      }
      setProducts((current) => editor.id
        ? current.map((item) => item.id === saved.id ? saved : item)
        : [saved, ...current])
      if (plan.thenMarkSold && !markSoldError) await reloadProductsAndOrders()
      clearPendingFiles()
      setEditor(null)
      setNotice(markSoldError
        ? `As informações foram salvas, mas a bolsa não foi marcada como vendida: ${markSoldError}`
        : cleanupFailed
          ? 'Bolsa salva, mas não foi possível apagar um arquivo removido do armazenamento.'
          : 'Bolsa salva no banco de dados.')
      setSection('products')
    } catch (error) {
      setNotice(error.message || 'Não foi possível salvar a bolsa. Tente novamente.')
    } finally {
      setIsSavingProduct(false)
    }
  }

  function markSold(product) {
    const shouldMarkSold = window.confirm(`Marcar ${product.name} como vendida? Se houver um pedido Pix aberto para esta bolsa, ele será confirmado como pago.`)
    if (!shouldMarkSold) return
    runAction(`product:${product.id}`, async () => {
      await markProductSold(product.id)
      setProducts((current) => current.map((item) => item.id === product.id ? { ...item, status: 'sold' } : item))
      await reloadProductsAndOrders()
      setNotice(`${product.name} marcada como vendida.`)
    })
  }

  async function saveSettings(event) {
    event.preventDefault()
    const cardLinkMinCents = minFieldToCents(cardLinkMinText)
    if (cardLinkMinCents === null) {
      setNotice('Confira o valor mínimo para cartão em 3x. Use 0 para não ter mínimo.')
      return
    }
    try {
      const response = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...settings, cardLinkMinCents }),
      })
      const saved = await response.json()
      if (!response.ok) throw new Error(saved.error || 'Não foi possível salvar as configurações.')
      setSettings(saved)
      setCardLinkMinText(minCentsToField(saved.cardLinkMinCents))
      setNotice('Configurações salvas no banco de dados.')
    } catch (error) {
      setNotice(error.message || 'Não foi possível salvar as configurações. Tente novamente.')
    }
  }

  function selectMainImage(event) {
    const file = event.target.files?.[0]
    if (file) {
      if (pendingFiles.mainImage && editor.image.startsWith('blob:')) URL.revokeObjectURL(editor.image)
      else stageMediaRemoval(editor.image, setPendingFiles)
      setPendingFiles((current) => ({ ...current, mainImage: file }))
      updateEditor('image', URL.createObjectURL(file))
    }
    event.target.value = ''
  }

  function addGalleryImages(event) {
    const files = Array.from(event.target.files ?? [])
    if (!files.length) return
    const pendingImages = files.map((file) => ({ file, previewUrl: URL.createObjectURL(file) }))
    setPendingFiles((current) => ({ ...current, gallery: [...current.gallery, ...pendingImages] }))
    setEditor((current) => ({
      ...current,
      media: {
        ...current.media,
        images: [...current.media.images, ...pendingImages.map(({ file, previewUrl }) => ({
          src: previewUrl,
          label: file.name,
        }))],
      },
    }))
    event.target.value = ''
  }

  function removeGalleryImage(image) {
    if (image.src.startsWith('blob:')) {
      URL.revokeObjectURL(image.src)
      setPendingFiles((current) => ({
        ...current,
        gallery: current.gallery.filter((item) => item.previewUrl !== image.src),
      }))
    } else {
      stageMediaRemoval(image.src, setPendingFiles)
    }
    setEditor((current) => ({
      ...current,
      media: { ...current.media, images: current.media.images.filter((item) => item.src !== image.src) },
    }))
  }

  function removeVideo() {
    if (editor.media.video?.startsWith('blob:')) {
      URL.revokeObjectURL(editor.media.video)
      setPendingFiles((current) => ({ ...current, video: null }))
    } else {
      if (editor.media.video) stageMediaRemoval(editor.media.video, setPendingFiles)
    }
    setEditor((current) => ({ ...current, media: { ...current.media, video: null } }))
  }

  function setVideo(event) {
    const file = event.target.files?.[0]
    if (file) {
      if (pendingFiles.video && editor.media.video?.startsWith('blob:')) URL.revokeObjectURL(editor.media.video)
      else if (editor.media.video) stageMediaRemoval(editor.media.video, setPendingFiles)
      setPendingFiles((current) => ({ ...current, video: file }))
      setEditor((current) => ({
        ...current,
        media: { ...current.media, video: URL.createObjectURL(file) },
      }))
    }
    event.target.value = ''
  }

  return (
    <div className="owner-page">
      <div className="owner-shell">
        <header className="owner-topbar">
          <a className="owner-brand" href="/" aria-label="Voltar à loja">
            <img src="/images/logo/logo.JPG" alt="Poucas boas bolsas" />
            <span><strong>Poucas boas bolsas</strong><small>Painel da proprietária</small></span>
          </a>
          <div className="owner-account-actions">
            <button className="owner-text-button owner-signout-button" type="button" onClick={onSignOut}>Sair</button>
            <a className="owner-store-link" href="/">Ver loja ↗</a>
          </div>
        </header>

        {import.meta.env.DEV && localMode && <LocalDevAdminBanner />}

        <div className="owner-demo-note" role="status">
          <strong>Dados conectados</strong>
          <span>Produtos e configurações são salvos no banco; fotos e vídeos são armazenados no Netlify Blobs.</span>
        </div>

        <div className="owner-layout">
          <nav className="owner-nav" aria-label="Navegação do painel">
            {sections.map((item) => (
              <button
                className={section === item.id ? 'owner-nav-link is-active' : 'owner-nav-link'}
                type="button"
                key={item.id}
                onClick={() => {
                  setSection(item.id)
                    cancelEditor()
                  setNotice('')
                }}
              >
                <span aria-hidden="true">{item.icon}</span>{item.label}
              </button>
            ))}
          </nav>

          <main className="owner-main">
            {notice && <p className="owner-notice" role="status">{notice}</p>}

            {dataStatus === 'loading' && <p className="owner-panel owner-access-message" role="status">Carregando os dados da loja…</p>}
            {dataStatus === 'error' && (
              <div className="owner-panel owner-empty" role="alert">
                <h2>Não foi possível carregar o painel</h2>
                <p>{dataError}</p>
                <button className="owner-primary-button" type="button" onClick={loadDashboardData}>Tentar novamente</button>
              </div>
            )}

            {dataStatus === 'ready' && section === 'overview' && (
              <section aria-labelledby="owner-title">
                <div className="owner-heading-row">
                  <div>
                    <p className="owner-eyebrow">Sua loja, com carinho</p>
                    <h1 id="owner-title">Olá, Francita <span aria-hidden="true">✦</span></h1>
                    <p className="owner-subtitle">Acompanhe as bolsas e os pedidos em um só lugar.</p>
                  </div>
                  <button className="owner-primary-button" type="button" onClick={() => { setSection('products'); openEditor(null) }}>
                    + Adicionar bolsa
                  </button>
                </div>

                <div className="owner-stat-grid">
                  <div className="owner-stat"><span>Bolsas cadastradas</span><strong>{products.length}</strong><small>Catálogo atual</small></div>
                  <div className="owner-stat"><span>Disponíveis</span><strong>{availableCount}</strong><small>Podem ser compradas</small></div>
                  <div className="owner-stat"><span>Aguardando Pix</span><strong>{pendingPixCount}</strong><small>Pedidos aguardando confirmação</small></div>
                  <div className="owner-stat"><span>Aguardando cartão (link)</span><strong>{pendingCardLinkCount}</strong><small>Enviar link e confirmar pagamento</small></div>
                </div>

                <div className="owner-content-grid">
                  <section className="owner-panel">
                    <div className="owner-panel-heading"><h2>Bolsas recentes</h2><button type="button" className="owner-text-button" onClick={() => setSection('products')}>Ver catálogo</button></div>
                    {products.slice(0, 4).map((product) => (
                      <div className="owner-product-row" key={product.id}>
                        <img src={product.image} alt="" />
                        <span><strong>{product.name}</strong><small>{product.status === 'sold' ? 'Vendida' : 'Disponível'}</small></span>
                        <b>{formatPrice(product.price)}</b>
                      </div>
                    ))}
                  </section>
                  <section className="owner-panel">
                    <div className="owner-panel-heading"><h2>Precisa de atenção</h2></div>
                    <AttentionList orders={orders} ordersError={ordersError} onOpenOrders={() => setSection('orders')} />
                  </section>
                </div>
              </section>
            )}

            {dataStatus === 'ready' && section === 'products' && (
              <section aria-labelledby="products-title">
                <div className="owner-heading-row">
                  <div><p className="owner-eyebrow">Catálogo</p><h1 id="products-title">Suas bolsas</h1><p className="owner-subtitle">Edite as informações e mídias de cada peça.</p></div>
                  <button className="owner-primary-button" type="button" onClick={() => openEditor(null)}>+ Adicionar bolsa</button>
                </div>

                {editor ? (
                  <form className="owner-panel owner-product-form" onSubmit={saveProduct}>
                    <div className="owner-panel-heading"><h2>{editor.id ? 'Editar bolsa' : 'Nova bolsa'}</h2><button type="button" className="owner-text-button" onClick={cancelEditor}>Cancelar</button></div>
                    <label>Nome da bolsa<input value={editor.name} onChange={(event) => updateEditor('name', event.target.value)} placeholder="Ex.: Bolsa Afrodite" required /></label>
                    <div className="owner-form-grid">
                      <label>Preço (R$)<input type="number" min="0" step="0.01" value={editor.price} onChange={(event) => updateEditor('price', event.target.value)} required /></label>
                      <label>Peso da bolsa, sem embalagem (g)<input type="number" min="0" step="1" value={editor.weightGrams} onChange={(event) => updateEditor('weightGrams', event.target.value)} placeholder="Preencher quando souber" /></label>
                    </div>
                    <label>Descrição<textarea rows="4" value={editor.description} onChange={(event) => updateEditor('description', event.target.value)} /></label>
                    <label>Materiais <span>(separe por vírgulas)</span><input value={materialText} onChange={(event) => setMaterialText(event.target.value)} placeholder="Crochê, cetim, miçangas" /></label>
                    <label>Status<select value={editor.status} onChange={(event) => updateEditor('status', event.target.value)}><option value="available">Disponível</option><option value="sold">Vendida</option></select></label>

                    <fieldset className="owner-media-fieldset">
                      <legend>Fotos e vídeo</legend>
                      <p className="owner-file-note">Os arquivos selecionados serão enviados ao salvar. Limite de 4 MB por arquivo.</p>
                      <p className="owner-file-note">Para remover uma foto ou vídeo, clique em Remover e salve a bolsa.</p>
                      <div className="owner-media-preview"><img src={editor.image || '/images/logo/logo.JPG'} alt="Prévia da foto principal" /><label>Foto principal<input type="file" accept="image/jpeg,image/png,image/webp" onChange={selectMainImage} /></label></div>
                      <label>Adicionar outras fotos<input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={addGalleryImages} /></label>
                      {editor.media.images.length > 0 && <div className="owner-extra-photos">{editor.media.images.map((image, index) => (
                        <div className="owner-extra-photo" key={`${image.src}-${index}`}>
                          <img src={image.src} alt={image.label || 'Outra foto da bolsa'} />
                          <button type="button" onClick={() => removeGalleryImage(image)} aria-label={`Remover foto ${image.label || index + 1}`}>Remover</button>
                        </div>
                      ))}</div>}
                      <label>Adicionar ou substituir vídeo<input type="file" accept="video/mp4" onChange={setVideo} /></label>
                      {editor.media.video && <div className="owner-video-actions"><p className="owner-file-note">{pendingFiles.video ? 'Novo vídeo selecionado ✓' : 'Vídeo cadastrado ✓'}</p><button type="button" onClick={removeVideo}>Remover vídeo</button></div>}
                    </fieldset>
                    <button className="owner-primary-button" type="submit" disabled={isSavingProduct || Boolean(pendingAction)}>{isSavingProduct ? 'Enviando e salvando…' : 'Salvar bolsa'}</button>
                  </form>
                ) : (
                  <section className="owner-panel">
                    <div className="owner-table-wrap">
                      <table className="owner-table">
                        <thead><tr><th>Bolsa</th><th>Preço</th><th>Status</th><th>Ações</th></tr></thead>
                        <tbody>{products.map((product) => (
                          <tr key={product.id}>
                            <td><span className="owner-table-product"><img src={product.image} alt="" /><strong>{product.name}</strong></span></td>
                            <td className="owner-price-cell">{formatPrice(product.price)}</td>
                            <td><span className={`owner-status ${product.status}`}>{product.status === 'sold' ? 'Vendida' : 'Disponível'}</span></td>
                            <td><div className="owner-row-actions"><button type="button" className="owner-text-button" onClick={() => openEditor(product)}>Editar</button>{product.status !== 'sold' && <button type="button" className="owner-text-button" disabled={Boolean(pendingAction)} onClick={() => markSold(product)}>{pendingAction === `product:${product.id}` ? 'Salvando…' : 'Marcar vendida'}</button>}</div></td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                    <p className="owner-muted-note">{soldCount} bolsa(s) marcada(s) como vendida(s).</p>
                  </section>
                )}
              </section>
            )}

            {dataStatus === 'ready' && section === 'orders' && (
              <section aria-labelledby="orders-title">
                <div className="owner-heading-row"><div><p className="owner-eyebrow">Vendas</p><h1 id="orders-title">Pedidos</h1><p className="owner-subtitle">Confira o pagamento e acompanhe a entrega.</p></div></div>
                {ordersError ? (
                  <div className="owner-panel owner-empty" role="alert">
                    <h2>Não foi possível carregar os pedidos</h2>
                    <p>{ordersError}</p>
                    <button className="owner-primary-button" type="button" onClick={fetchOrdersSafely}>Tentar novamente</button>
                  </div>
                ) : orders.length ? orders.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    busy={Boolean(pendingAction)}
                    onConfirmPayment={handleConfirmPayment}
                    onCancel={handleCancelOrder}
                    onFulfillment={handleFulfillment}
                  />
                )) : <div className="owner-panel owner-empty"><h2>Nenhum pedido por enquanto</h2><p>Os novos pedidos aparecerão aqui.</p></div>}
              </section>
            )}

            {dataStatus === 'ready' && section === 'settings' && (
              <section aria-labelledby="settings-title">
                <div className="owner-heading-row"><div><p className="owner-eyebrow">Preferências da loja</p><h1 id="settings-title">Configurações</h1><p className="owner-subtitle">Informações para pagamento e embalagem.</p></div></div>
                <form className="owner-panel owner-settings-form" onSubmit={saveSettings}>
                  <h2>Pix</h2>
                  <label>Chave Pix<input value={settings.pixKey} onChange={(event) => setSettings({ ...settings, pixKey: event.target.value })} /></label>
                  <label>Nome que aparece ao pagador<input value={settings.pixRecipient} onChange={(event) => setSettings({ ...settings, pixRecipient: event.target.value })} placeholder="Nome da titular da chave" /></label>
                  <label>Cidade para o QR Code Pix<input value={settings.pixCity} onChange={(event) => setSettings({ ...settings, pixCity: event.target.value })} /></label>
                  <label>WhatsApp da loja<input type="tel" value={settings.sellerWhatsapp} onChange={(event) => setSettings({ ...settings, sellerWhatsapp: event.target.value })} placeholder="DDD e número com código do país" /></label>
                  <CardLinkMinSetting value={cardLinkMinText} onChange={setCardLinkMinText} />
                  <h2>Envio</h2>
                  <label>CEP de origem<input value={settings.originCep} onChange={(event) => setSettings({ ...settings, originCep: event.target.value })} /></label>
                  <div className="owner-form-grid owner-dimensions"><label>Comprimento (cm)<input type="number" value={settings.boxLength} onChange={(event) => setSettings({ ...settings, boxLength: event.target.value })} /></label><label>Largura (cm)<input type="number" value={settings.boxWidth} onChange={(event) => setSettings({ ...settings, boxWidth: event.target.value })} /></label><label>Altura (cm)<input type="number" value={settings.boxHeight} onChange={(event) => setSettings({ ...settings, boxHeight: event.target.value })} /></label></div>
                  <div className="owner-form-grid"><label>Peso da caixa (g)<input type="number" value={settings.boxWeight} onChange={(event) => setSettings({ ...settings, boxWeight: event.target.value })} /></label><label>Bolsas por caixa<input type="number" min="1" value={settings.bagsPerBox} onChange={(event) => setSettings({ ...settings, bagsPerBox: event.target.value })} /></label></div>
                  <div className="owner-form-grid"><label>Frete PAC grátis a partir de<input type="number" min="1" value={settings.freePacItems} onChange={(event) => setSettings({ ...settings, freePacItems: event.target.value })} /></label><span className="owner-settings-hint">O SEDEX continua pago.</span></div>
                  <div className="owner-form-grid"><label>Prazo mínimo (dias úteis)<input type="number" min="1" value={settings.deliveryMin} onChange={(event) => setSettings({ ...settings, deliveryMin: event.target.value })} /></label><label>Prazo máximo (dias úteis)<input type="number" min="1" value={settings.deliveryMax} onChange={(event) => setSettings({ ...settings, deliveryMax: event.target.value })} /></label></div>
                  <button className="owner-primary-button" type="submit">Salvar configurações</button>
                </form>
              </section>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}

export default OwnerDashboard
