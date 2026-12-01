import { useCallback, useEffect, useState } from 'react'
import Header from './components/Header.jsx'
import ProductGrid from './components/ProductGrid.jsx'
import ProductDetailsDialog from './components/ProductDetailsDialog.jsx'
import CartDialog from './components/CartDialog.jsx'
import AboutPage from './components/AboutPage.jsx'
import CheckoutPage from './components/CheckoutPage.jsx'
import { CustomerOrderPage, PaymentCancelPage, PaymentSuccessPage } from './components/CustomerOrderPages.jsx'
import OwnerAccess from './components/OwnerAccess.jsx'
import SiteFooter from './components/SiteFooter.jsx'
import PolicyPage from './components/PolicyPage.jsx'
import { findPolicyByPath } from './content/storeInfo.js'
import { products as staticProducts } from './data/products.js'
import { productMedia } from './data/productMedia.js'
import { addUniqueBagToCart, countUniqueBags } from './data/cart.js'
import { planHeaderNavigation } from './data/navigation.js'
import {
  KNOWN_RESERVATIONS_STORAGE_KEY,
  RESERVATION_CHANGE_STORAGE_KEY,
  RESERVATION_EXPIRED_MESSAGE,
  formatReservationCountdown,
  getReservationErrorMessage,
  getEarliestReservation,
  getReservationNotice,
  getOrCreateCustomerId,
  getReservationRemainingMs,
  readKnownReservations,
  reconcileReservationSnapshot,
  writeKnownReservations,
} from './data/reservations.js'

const shippingApiUrl = import.meta.env.DEV
  ? 'http://localhost:8787'
  : 'https://poucas-i-boas-api.poucaseboaswebsite.workers.dev'

const defaultStoreSettings = {
  pixKey: 'francitacollistet@hotmail.com',
  pixRecipient: '',
  originCep: '29090-030',
  boxLength: '30',
  boxWidth: '28',
  boxHeight: '5',
  boxWeight: '35',
  bagsPerBox: '2',
  freePacItems: '2',
  deliveryMin: '7',
  deliveryMax: '15',
}

function getCustomerRoute(location = window.location) {
  const url = new URL(location.href)
  if (url.pathname === '/checkout/success') return { type: 'success', orderId: url.searchParams.get('order_id') ?? '' }
  if (url.pathname === '/checkout/cancel') return { type: 'cancel', orderId: url.searchParams.get('order_id') ?? '' }
  const orderPath = /^\/pedido\/([^/]+)\/?$/.exec(url.pathname)
  if (orderPath) {
    try { return { type: 'order', orderId: decodeURIComponent(orderPath[1]) } } catch { return { type: 'order', orderId: '' } }
  }
  return null
}

function App() {
  const isOwnerRoute = window.location.pathname.replace(/\/$/, '') === '/admin'
  const hasIdentityCallback = /(?:invite_token|access_token|confirmation_token|recovery_token|email_change_token)=/.test(window.location.hash)
  const [activePage, setActivePage] = useState('shop')
  const [customerRoute, setCustomerRoute] = useState(() => getCustomerRoute())
  const [policyPage, setPolicyPage] = useState(() => findPolicyByPath(window.location.pathname))
  const [products, setProducts] = useState(() => staticProducts.map((product) => ({
    ...product,
    media: productMedia[product.id] ?? { images: [], video: null },
  })))
  const [productsStatus, setProductsStatus] = useState('loading')
  const [customerId, setCustomerId] = useState('')
  const [reservationStatus, setReservationStatus] = useState('loading')
  const [reservations, setReservations] = useState({})
  const [reservationOwners, setReservationOwners] = useState({})
  const [reservationNotice, setReservationNotice] = useState('')
  const [pendingReservationProductId, setPendingReservationProductId] = useState('')
  const [clockTick, setClockTick] = useState(() => performance.now())
  const [storeSettings, setStoreSettings] = useState(defaultStoreSettings)
  const [selectedProduct, setSelectedProduct] = useState(null)
  const [cartOpen, setCartOpen] = useState(false)
  const [cartItems, setCartItems] = useState([])
  const cartCount = countUniqueBags(cartItems)

  useEffect(() => {
    const handlePopState = () => {
      setCustomerRoute(getCustomerRoute())
      setPolicyPage(findPolicyByPath(window.location.pathname))
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => {
    try {
      setCustomerId(getOrCreateCustomerId())
    } catch {
      setReservationStatus('error')
      setReservationNotice('Não foi possível salvar a identificação deste navegador. Ative o armazenamento local e tente novamente.')
    }
  }, [])

  useEffect(() => {
    if (isOwnerRoute || hasIdentityCallback) return undefined

    let isMounted = true
    fetch('/api/products')
      .then((response) => {
        if (!response.ok) throw new Error('Products API unavailable')
        return response.json()
      })
      .then((savedProducts) => {
        if (!Array.isArray(savedProducts)) throw new Error('Products API returned invalid data')
        if (isMounted) {
          setProducts(savedProducts)
          setProductsStatus('ready')
        }
      })
      .catch(() => {
        if (isMounted) setProductsStatus('error')
      })

    fetch('/api/settings')
      .then((response) => (response.ok ? response.json() : null))
      .then((savedSettings) => {
        if (isMounted && savedSettings) setStoreSettings(savedSettings)
      })
      .catch(() => {})

    return () => {
      isMounted = false
    }
  }, [isOwnerRoute, hasIdentityCallback])

  const refreshReservations = useCallback(async () => {
    if (!customerId || productsStatus !== 'ready') return false
    setReservationStatus('loading')
    try {
      const productIds = products.map((product) => product.id)
      const query = new URLSearchParams({ productIds: productIds.join(',') })
      const response = await fetch(`${shippingApiUrl}/api/reservations/status?${query}`, {
        headers: { 'X-Customer-ID': customerId },
      })
      const result = await response.json()
      if (!response.ok || !Array.isArray(result.reservations) || !Number.isFinite(result.serverNow)) {
        throw new Error(result.error || 'Não foi possível confirmar as reservas.')
      }

      const receivedAt = performance.now()
      const snapshot = reconcileReservationSnapshot({
        products,
        reservations: result.reservations,
        serverNow: result.serverNow,
        knownReservations: readKnownReservations(),
        receivedAt,
      })
      setCartItems(snapshot.cartItems)
      setReservations(snapshot.nextKnownReservations)
      setReservationOwners(snapshot.reservationOwners)
      writeKnownReservations(snapshot.nextKnownReservations)
      setReservationStatus('ready')
      setReservationNotice((current) => getReservationNotice(snapshot.expiredProductIds, current))
      return true
    } catch (error) {
      setReservationStatus('error')
      setReservationNotice((current) => current === RESERVATION_EXPIRED_MESSAGE
        ? current
        : error.message || 'Não foi possível confirmar as reservas agora. Tente novamente.')
      return false
    }
  }, [customerId, products, productsStatus])

  useEffect(() => {
    if (customerId && productsStatus === 'ready') refreshReservations()
  }, [customerId, productsStatus, refreshReservations])

  useEffect(() => {
    if (!customerId || productsStatus !== 'ready') return undefined
    const refresh = () => refreshReservations()
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    const onStorage = (event) => {
      if (event.key === RESERVATION_CHANGE_STORAGE_KEY) refresh()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [customerId, productsStatus, refreshReservations])

  useEffect(() => {
    if (!customerId || productsStatus !== 'ready' || reservationStatus !== 'ready') return undefined
    const interval = window.setInterval(() => {
      const now = performance.now()
      setClockTick(now)
      const expiredIds = Object.entries(reservations)
        .filter(([, reservation]) => getReservationRemainingMs(reservation, now) <= 0)
        .map(([productId]) => productId)
      if (!expiredIds.length) return

      setCartItems((current) => current.filter((item) => !expiredIds.includes(item.product.id)))
      setReservations((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !expiredIds.includes(id))))
      setReservationOwners((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !expiredIds.includes(id))))
      const known = readKnownReservations()
      expiredIds.forEach((id) => delete known[id])
      writeKnownReservations(known)
      setReservationNotice(getReservationNotice(expiredIds))
      window.localStorage.setItem(RESERVATION_CHANGE_STORAGE_KEY, crypto.randomUUID())
      refreshReservations()
    }, 1000)
    return () => window.clearInterval(interval)
  }, [customerId, productsStatus, reservationStatus, reservations, refreshReservations])

  useEffect(() => {
    if (isOwnerRoute || hasIdentityCallback) {
      document.title = 'Painel da proprietária | Poucas boas bolsas'
      return
    }

    const pageMetadata = {
      shop: {
        title: 'Poucas boas bolsas | Bolsas feitas à mão',
        description: 'Conheça as bolsas feitas à mão da Poucas boas bolsas. Peças únicas em tecido, crochê e tricô.',
      },
      about: {
        title: 'Sobre mim | Poucas boas bolsas',
        description: 'Conheça Francita e seu universo criativo de bolsas feitas à mão, com crochê, tricô, tecidos e bordados.',
      },
      checkout: {
        title: 'Finalizar pedido | Poucas boas bolsas',
        description: 'Revise seu pedido e veja as opções de pagamento da Poucas boas bolsas.',
      },
    }
    const { title, description } = policyPage
      ? { title: `${policyPage.title} | Poucas boas bolsas`, description: policyPage.description }
      : pageMetadata[activePage] ?? pageMetadata.shop
    document.title = title

    document.querySelector('meta[name="description"]')?.setAttribute(
      'content',
      description,
    )
  }, [activePage, policyPage, isOwnerRoute, hasIdentityCallback])

  async function addToCart(product) {
    const currentProduct = products.find((item) => item.id === product.id)
    if (productsStatus !== 'ready' || reservationStatus !== 'ready' || currentProduct?.status !== 'available'
      || reservationOwners[product.id] === 'other' || cartItems.some((item) => item.product.id === product.id)) {
      return { success: false, error: 'Não foi possível reservar esta bolsa agora.' }
    }

    setPendingReservationProductId(product.id)
    try {
      const response = await fetch(`${shippingApiUrl}/api/reservations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Customer-ID': customerId },
        body: JSON.stringify({ productId: product.id, quantity: 1 }),
      })
      const result = await response.json()
      if (!response.ok) {
        if (response.status === 409 && result.error === 'Esta bolsa está reservada no momento. Tente novamente mais tarde.') {
          setReservationOwners((current) => ({ ...current, [product.id]: 'other' }))
        }
        const errorMessage = getReservationErrorMessage(response.status, result.error)
        return { success: false, error: errorMessage }
      }

      const reservation = {
        expiresAt: result.expiresAt,
        serverNow: result.serverNow,
        receivedAt: performance.now(),
      }
      setCartItems((items) => addUniqueBagToCart(items, currentProduct))
      setReservations((current) => ({ ...current, [product.id]: reservation }))
      setReservationOwners((current) => ({ ...current, [product.id]: 'self' }))
      const known = readKnownReservations()
      known[product.id] = reservation
      writeKnownReservations(known)
      window.localStorage.setItem(RESERVATION_CHANGE_STORAGE_KEY, crypto.randomUUID())
      setReservationNotice('')
      return { success: true }
    } catch {
      const message = 'Não foi possível reservar esta bolsa agora. Verifique sua conexão e tente novamente.'
      return { success: false, error: message }
    } finally {
      setPendingReservationProductId('')
    }
  }

  async function removeFromCart(productId) {
    try {
      const response = await fetch(`${shippingApiUrl}/api/reservations/${encodeURIComponent(productId)}`, {
        method: 'DELETE',
        headers: { 'X-Customer-ID': customerId },
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Não foi possível liberar a reserva.')
      setCartItems((items) => items.filter((item) => item.product.id !== productId))
      setReservations((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== productId)))
      setReservationOwners((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== productId)))
      const known = readKnownReservations()
      delete known[productId]
      writeKnownReservations(known)
      window.localStorage.setItem(RESERVATION_CHANGE_STORAGE_KEY, crypto.randomUUID())
    } catch (error) {
      setReservationNotice(error.message || 'Não foi possível liberar a reserva agora. Tente novamente.')
    }
  }

  const displayedProducts = products.map((product) => ({
    ...product,
    status: product.status === 'available' && reservationOwners[product.id] === 'other'
      ? 'reserved'
      : product.status,
  }))
  const earliestReservation = getEarliestReservation(reservations, clockTick)
  const reservationCountdown = earliestReservation
    ? formatReservationCountdown(earliestReservation.remainingMs)
    : ''
  const reservationExpiresSoon = Boolean(earliestReservation && earliestReservation.remainingMs <= 15 * 60 * 1000)

  async function enterCheckout() {
    const items = cartItems.map(({ product }) => ({ productId: product.id, quantity: 1 }))
    if (items.length) {
      try {
        const response = await fetch(`${shippingApiUrl}/api/reservations/checkout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Customer-ID': customerId },
          body: JSON.stringify({ items }),
        })
        const result = await response.json()
        if (response.ok && Array.isArray(result.reservations) && Number.isFinite(result.serverNow)) {
          const receivedAt = performance.now()
          const extended = Object.fromEntries(result.reservations.map(({ productId, expiresAt }) => [productId, {
            expiresAt,
            serverNow: result.serverNow,
            receivedAt,
          }]))
          setReservations((current) => ({ ...current, ...extended }))
          const known = { ...readKnownReservations(), ...extended }
          writeKnownReservations(known)
        } else {
          if (response.status === 409) await refreshReservations()
          setReservationNotice((current) => current === RESERVATION_EXPIRED_MESSAGE
            ? current
            : result.error || 'Não foi possível estender a reserva para o checkout.')
        }
      } catch {
        setReservationNotice((current) => current === RESERVATION_EXPIRED_MESSAGE
          ? current
          : 'Não foi possível confirmar a reserva para o checkout. Tente novamente.')
      }
    }
    setCartOpen(false)
    setActivePage('checkout')
  }

  function leaveCustomerRoute(next = '/') {
    window.history.pushState({}, '', next)
    setCustomerRoute(getCustomerRoute())
    if (next === '/') setActivePage('shop')
  }

  function openPolicyPage(policy) {
    window.history.pushState({}, '', policy.path)
    setCustomerRoute(null)
    setPolicyPage(policy)
    window.scrollTo(0, 0)
  }

  // Header/footer navigation: leaving a policy page or an order page (/pedido/..., /checkout/...)
  // puts the URL back to "/", like "Voltar para a loja".
  function navigateTo(page) {
    const plan = planHeaderNavigation(page, { customerRoute, policyPage })
    if (plan.pushUrl) window.history.pushState({}, '', plan.pushUrl)
    setCustomerRoute(plan.customerRoute)
    setPolicyPage(plan.policyPage)
    setActivePage(plan.activePage)
  }

  if (isOwnerRoute || hasIdentityCallback) return <OwnerAccess />

  return (
    <div className="page-frame" id="inicio">
      <div className="page-container">
        <div className="store-panel">
          <Header
            cartCount={cartCount}
            onOpenCart={() => setCartOpen(true)}
            activePage={activePage}
            onNavigate={navigateTo}
          />
          <p className="shipping-promo-banner">
            Na compra de {storeSettings.freePacItems} ou mais bolsas, o frete PAC é grátis. 10% de desconto no PIX.
          </p>
          <main>
            {policyPage ? (
              <PolicyPage policy={policyPage} onShop={() => navigateTo('shop')} />
            ) : activePage === 'about' ? (
              <AboutPage onShopClick={() => setActivePage('shop')} />
            ) : customerRoute?.type === 'success' ? (
              <PaymentSuccessPage orderId={customerRoute.orderId} onShop={() => leaveCustomerRoute('/')} />
            ) : customerRoute?.type === 'cancel' ? (
              <PaymentCancelPage
                orderId={customerRoute.orderId}
                onRetry={() => { leaveCustomerRoute('/'); setActivePage('checkout') }}
                onShop={() => leaveCustomerRoute('/')}
              />
            ) : customerRoute?.type === 'order' ? (
              <CustomerOrderPage orderId={customerRoute.orderId} onShop={() => leaveCustomerRoute('/')} />
            ) : activePage === 'checkout' ? (
        <CheckoutPage
                items={cartItems}
                customerId={customerId}
          reservationCountdown={reservationCountdown}
          reservationExpiresSoon={reservationExpiresSoon}
          reservationNotice={reservationNotice}
          onDismissReservationNotice={() => setReservationNotice('')}
                onReservationInvalid={() => refreshReservations()}
                onBackToCart={() => {
                  setActivePage('shop')
                  setCartOpen(true)
                }}
                onContinueShopping={() => setActivePage('shop')}
              />
            ) : (
              <ProductGrid
                products={displayedProducts}
                onOpenProduct={setSelectedProduct}
                availabilityMessage={productsStatus === 'error' || reservationStatus === 'error'
                  ? reservationNotice || 'Não foi possível verificar a disponibilidade agora. Tente novamente em instantes.'
                  : ''}
              />
            )}
          </main>
        </div>

        <SiteFooter
          onOpenPolicy={openPolicyPage}
          onOpenAbout={() => {
            navigateTo('about')
            window.scrollTo(0, 0)
          }}
        />
      </div>
      {selectedProduct && (
        <ProductDetailsDialog
          product={displayedProducts.find((product) => product.id === selectedProduct.id) ?? selectedProduct}
          settings={storeSettings}
          canAddToCart={productsStatus === 'ready' && reservationStatus === 'ready'
            && products.find((product) => product.id === selectedProduct.id)?.status === 'available'
            && reservationOwners[selectedProduct.id] !== 'other'}
          isInCart={cartItems.some((item) => item.product.id === selectedProduct.id)}
          isReserving={pendingReservationProductId === selectedProduct.id}
          onClose={() => setSelectedProduct(null)}
          onAddToCart={addToCart}
          onContinueShopping={() => setSelectedProduct(null)}
          onOpenCart={() => {
            setSelectedProduct(null)
            setCartOpen(true)
          }}
        />
      )}
      {cartOpen && (
        <CartDialog
          items={cartItems}
          reservationCountdown={reservationCountdown}
          reservationExpiresSoon={reservationExpiresSoon}
          reservationNotice={reservationNotice}
          onDismissReservationNotice={() => setReservationNotice('')}
          onClose={() => setCartOpen(false)}
          onRemove={removeFromCart}
          onContinueShopping={() => setCartOpen(false)}
          onCheckout={enterCheckout}
        />
      )}
    </div>
  )
}

export default App;
