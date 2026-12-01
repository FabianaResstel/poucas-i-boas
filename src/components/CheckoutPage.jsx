import { useEffect, useRef, useState } from 'react'
import { formatPrice } from '../data/products.js'
import { getUniqueCartItems } from '../data/cart.js'
import { calculateCheckoutTotal, cardLinkBelowMinimum, cartContentsChanged, getEmptyCheckoutMessage, shouldShowCheckoutDetails } from '../data/checkout.js'
import { calculatePixAmounts } from '../data/pix.js'
import { saveCustomerOrder, customerOrderUrl } from '../data/customer-orders.js'
import { cepToUf, formatCepDisplay } from '../data/cep-uf.js'

// 5K: Pix + manual card link. The Stripe card ('card') is switched off in the Worker.
const paymentMethods = [
  { id: 'pix', label: 'Pix', description: 'Ganhe 10% de desconto nas bolsas.' },
  { id: 'card_link', label: 'Cartão em até 3x sem juros', description: 'Parcele em até 3x sem juros. Enviamos o link de pagamento seguro (PagBank ou Ton) pelo WhatsApp.' },
]

function formatCentsBrl(cents) {
  return formatPrice(cents / 100)
}

const shippingApiUrl = import.meta.env.DEV
  ? 'http://localhost:8787'
  : 'https://poucas-i-boas-api.poucaseboaswebsite.workers.dev'

export function PaymentsModeBanner({ mode }) {
  return mode === 'test' ? <p className="payments-test-banner" role="status">MODO TESTE</p> : null
}

export function PaymentMethodChoice({ paymentsMode, paymentMethod, onSelect, orderTotalCents = null, cardLinkMinCents = null }) {
  if (paymentsMode === 'off') return <p className="checkout-form-help" role="status">Pagamentos indisponíveis no momento.</p>
  if (!paymentsMode) return <p className="checkout-form-help" role="status">Verificando formas de pagamento…</p>
  const cardLinkDisabled = cardLinkBelowMinimum(orderTotalCents, cardLinkMinCents)
  return (
    <div className="payment-method-list">
      {paymentMethods.map((method) => {
        const disabled = method.id === 'card_link' && cardLinkDisabled
        const selected = paymentMethod === method.id && !disabled
        return (
          <label
            className={`payment-method${selected ? ' is-selected' : ''}${disabled ? ' is-disabled' : ''}`}
            key={method.id}
          >
            <input
              type="radio"
              name="payment-method"
              value={method.id}
              checked={selected}
              disabled={disabled}
              onChange={() => onSelect(method.id)}
            />
            <span>
              <strong>{method.label}</strong>
              <small>{disabled ? `Cartão em até 3x a partir de ${formatCentsBrl(cardLinkMinCents)}` : method.description}</small>
            </span>
          </label>
        )
      })}
    </div>
  )
}

export function checkoutButtonLabel(paymentMethod, isSubmitting = false) {
  if (isSubmitting) return 'Preparando seu pedido…'
  if (paymentMethod === 'pix') return 'Gerar Pix'
  if (paymentMethod === 'card_link') return 'Finalizar pedido'
  return 'Escolha como pagar'
}

function formatCep(value) {
  const digits = value.replace(/\D/g, '').slice(0, 8)
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits
}

// 5K-4b: CEP used for the frete (read-only text) and its state (filled from the CEP, locked).
// To change them, the customer changes the CEP above and calculates the frete again.
export function DeliveryCepState({ quotedCep }) {
  const uf = cepToUf(quotedCep) ?? ''
  return (
    <>
      <p className="checkout-field checkout-field-full checkout-delivery-cep">
        CEP: <strong>{formatCepDisplay(quotedCep)}</strong>
      </p>
      <label className="checkout-field">
        Estado (UF)
        <input type="text" autoComplete="address-level1" value={uf} readOnly aria-readonly="true" />
      </label>
    </>
  )
}

function CheckoutPage({ items, customerId, reservationCountdown, reservationExpiresSoon, reservationNotice, onDismissReservationNotice, onReservationInvalid, onBackToCart, onContinueShopping }) {
  const uniqueItems = getUniqueCartItems(items)
  const itemIds = uniqueItems.map(({ product }) => product.id)
  const itemIdsKey = itemIds.join('\u0000')
  const previousItemIds = useRef(itemIds)
  const quoteRequestId = useRef(0)
  const [paymentMethod, setPaymentMethod] = useState(null)
  const [paymentsMode, setPaymentsMode] = useState(null)
  const [paymentsError, setPaymentsError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [customerName, setCustomerName] = useState('')
  const [customerEmail, setCustomerEmail] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [address, setAddress] = useState({ street: '', number: '', neighborhood: '', complement: '', city: '' })
  const [cep, setCep] = useState('')
  // 5K-4b: the CEP the shown shipping options were calculated for (8 digits, '' = none yet).
  const [quotedCep, setQuotedCep] = useState('')
  const [cepError, setCepError] = useState('')
  const [shippingStepComplete, setShippingStepComplete] = useState(false)
  const [selectedShipping, setSelectedShipping] = useState(null)
  const [shippingOptions, setShippingOptions] = useState([])
  const [shippingError, setShippingError] = useState('')
  const [isCalculatingShipping, setIsCalculatingShipping] = useState(false)
  const subtotal = uniqueItems.reduce((sum, item) => sum + item.product.price, 0)
  const selectedOption = selectedShipping == null ? null : shippingOptions[selectedShipping]
  const total = calculateCheckoutTotal(subtotal, selectedOption)
  const bagsSubtotalCents = Math.round(subtotal * 100)
  const shippingCents = selectedOption ? Math.round((selectedOption.free ? 0 : selectedOption.price) * 100) : 0
  const pixAmounts = selectedOption ? calculatePixAmounts(bagsSubtotalCents, shippingCents) : null
  const [cardLinkMinCents, setCardLinkMinCents] = useState(null)
  // Order total for the card link minimum: bags + shipping, known only after a shipping choice.
  const orderTotalCents = selectedOption ? bagsSubtotalCents + shippingCents : null
  const cardLinkDisabled = cardLinkBelowMinimum(orderTotalCents, cardLinkMinCents)

  // 5K: minimum order value for "Cartão em até 3x" (store setting, 0 = no minimum).
  // If it can't be loaded, the card option is not greyed out and the Worker decides.
  useEffect(() => {
    let active = true
    fetch('/api/settings')
      .then((response) => (response.ok ? response.json() : null))
      .then((settings) => {
        const value = Number(settings?.cardLinkMinCents)
        if (active && Number.isSafeInteger(value) && value >= 0) setCardLinkMinCents(value)
      })
      .catch(() => {})
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (cardLinkDisabled && paymentMethod === 'card_link') setPaymentMethod(null)
  }, [cardLinkDisabled, paymentMethod])

  useEffect(() => {
    let active = true
    fetch(`${shippingApiUrl}/api/payments/mode`, { referrerPolicy: 'no-referrer' })
      .then((response) => {
        if (!response.ok) throw new Error('mode')
        return response.json()
      })
      .then(({ mode }) => {
        if (active) setPaymentsMode(['off', 'test', 'live'].includes(mode) ? mode : 'off')
      })
      .catch(() => {
        if (active) {
          setPaymentsMode('off')
          setPaymentsError('Não foi possível verificar as formas de pagamento. Tente novamente em instantes.')
        }
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!cartContentsChanged(previousItemIds.current, itemIds)) return
    previousItemIds.current = itemIds
    quoteRequestId.current += 1
    setShippingStepComplete(false)
    setSelectedShipping(null)
    setShippingOptions([])
    setShippingError('')
    setIsCalculatingShipping(false)
  }, [itemIdsKey])

  function handleCepChange(event) {
    setCep(formatCep(event.target.value))
    // 5K-4b: a quote still running for the old CEP must not come back for the new one.
    quoteRequestId.current += 1
    setIsCalculatingShipping(false)
    setQuotedCep('')
    setCepError('')
    setShippingStepComplete(false)
    setSelectedShipping(null)
    setShippingOptions([])
    setShippingError('')
  }

  async function handleShippingSubmit(event) {
    event.preventDefault()
    const digits = cep.replace(/\D/g, '')

    if (digits.length !== 8) {
      setCepError('Confira o CEP. Digite os 8 números para continuar.')
      setShippingStepComplete(false)
      setSelectedShipping(null)
      setShippingOptions([])
      return
    }

    setCepError('')
    setShippingStepComplete(false)
    setSelectedShipping(null)
    setShippingOptions([])
    setShippingError('')
    setIsCalculatingShipping(true)
    const currentRequestId = ++quoteRequestId.current
    try {
      const validationResponse = await fetch(`${shippingApiUrl}/api/reservations/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Customer-ID': customerId },
        body: JSON.stringify({ items: uniqueItems.map(({ product }) => ({ productId: product.id, quantity: 1 })) }),
      })
      if (!validationResponse.ok) {
        const validation = await validationResponse.json().catch(() => ({}))
        if (currentRequestId !== quoteRequestId.current) return
        if (validationResponse.status === 409) onReservationInvalid?.()
        throw new Error(validation.error || 'Sua reserva não está mais ativa. Volte ao carrinho para atualizar os itens.')
      }
      const response = await fetch(`${shippingApiUrl}/api/shipping/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Customer-ID': customerId },
        body: JSON.stringify({
          cep: digits,
          items: uniqueItems.map(({ product }) => ({ productId: product.id, quantity: 1 })),
        }),
      })
      const data = await response.json()
      if (currentRequestId !== quoteRequestId.current) return
      if (!response.ok || !Array.isArray(data) || data.length === 0) {
        if (response.status === 409) onReservationInvalid?.()
        throw new Error('Frete indisponível. Tente novamente mais tarde.')
      }
      setShippingOptions(data)
      setQuotedCep(digits)
      setShippingStepComplete(true)
    } catch (error) {
      if (currentRequestId === quoteRequestId.current) setShippingError(error.message || 'frete indisponível')
    } finally {
      if (currentRequestId === quoteRequestId.current) setIsCalculatingShipping(false)
    }
  }

  function updateAddress(field, value) {
    setAddress((current) => ({ ...current, [field]: value }))
  }

  async function handlePayment() {
    setPaymentsError('')
    if (!paymentsMode || paymentsMode === 'off') {
      setPaymentsError('Pagamentos indisponíveis no momento.')
      return
    }
    if (!customerId || !paymentMethod || !selectedOption || !shippingStepComplete) {
      setPaymentsError('Confira seus dados, calcule o frete e escolha uma forma de pagamento.')
      return
    }
    // 5K-4b: CEP and state always come from the CEP the frete was calculated for.
    const fullAddress = { ...address, postalCode: quotedCep, state: cepToUf(quotedCep) ?? '' }
    if (!customerName.trim() || !customerEmail.trim() || !customerPhone.trim()
      || !fullAddress.street.trim() || !fullAddress.number.trim() || !fullAddress.neighborhood.trim()
      || !fullAddress.city.trim() || !fullAddress.state.trim()) {
      setPaymentsError('Preencha seus dados e o endereço completo para continuar.')
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${shippingApiUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Customer-ID': customerId },
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          customerName,
          customerEmail,
          customerPhone,
          shippingAddress: fullAddress,
          cep: quotedCep,
          items: uniqueItems.map(({ product }) => ({ productId: String(product.id), quantity: 1 })),
          shippingOption: selectedOption.service,
          paymentMethod,
        }),
      })
      const order = await response.json().catch(() => null)
      if (!response.ok) {
        if (response.status === 409) onReservationInvalid?.()
        throw new Error(order?.error || 'Não foi possível criar o pedido. Confira sua reserva e tente novamente.')
      }
      // Saves only the Worker reply (no customer phone, name or address).
      saveCustomerOrder(order.orderId, order.customerAccessToken, ['pix', 'card_link'].includes(paymentMethod) ? order : null)
      window.history.pushState({}, '', customerOrderUrl(order.orderId, order.customerAccessToken))
      window.dispatchEvent(new PopStateEvent('popstate'))
    } catch (error) {
      setPaymentsError(error.message || 'Não foi possível concluir seu pedido. Verifique a conexão e tente novamente.')
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!shouldShowCheckoutDetails(uniqueItems)) {
    return (
      <section className="checkout-page" aria-labelledby="checkout-title">
        <div className="checkout-heading">
          <p className="dialog-eyebrow">Quase lá</p>
          <h1 id="checkout-title">Finalizar pedido</h1>
        </div>
        <div className="checkout-empty-state" role="status">
          <p>{getEmptyCheckoutMessage(uniqueItems, reservationNotice)}</p>
          {reservationNotice && (
            <button className="text-action" type="button" onClick={onDismissReservationNotice}>Entendi</button>
          )}
          <button className="primary-action" type="button" onClick={onContinueShopping}>Voltar para a loja</button>
        </div>
      </section>
    )
  }

  return (
    <section className="checkout-page" aria-labelledby="checkout-title">
      <button className="checkout-back-link" type="button" onClick={onBackToCart}>
        ← Voltar ao carrinho
      </button>
      <div className="checkout-heading">
        <p className="dialog-eyebrow">Quase lá</p>
        <h1 id="checkout-title">Finalizar pedido</h1>
        <p>Confira seus dados e escolha como deseja pagar.</p>
      </div>
      <PaymentsModeBanner mode={paymentsMode} />
      {reservationNotice && (
        <div className="cart-reservation-notice checkout-reservation-notice" role="status">
          <span>{reservationNotice}</span>
          <button className="text-action" type="button" onClick={onDismissReservationNotice}>Entendi</button>
        </div>
      )}
      {reservationExpiresSoon && (
        <p className="cart-reservation-warning" role="status">Sua reserva expira em breve. Finalize a compra para garantir sua bolsa.</p>
      )}
      {reservationCountdown && (
        <p className="cart-reservation-countdown" role="timer">Seus itens estão reservados por {reservationCountdown}</p>
      )}

      <div className="checkout-layout">
        <div className="checkout-forms">
          <section className="checkout-panel" aria-labelledby="delivery-title">
            <h2 id="delivery-title">Entrega</h2>
            <form onSubmit={handleShippingSubmit} noValidate>
              <div className="checkout-field-grid">
                <div className="checkout-field checkout-field-full">
                  <label htmlFor="delivery-cep">CEP</label>
                  <span className="checkout-cep-control">
                    <input
                      id="delivery-cep"
                      type="text"
                      inputMode="numeric"
                      autoComplete="postal-code"
                      placeholder="00000-000"
                      value={cep}
                      onChange={handleCepChange}
                      aria-invalid={Boolean(cepError)}
                      aria-describedby={cepError ? 'cep-error' : 'cep-help'}
                    />
                    <button className="primary-action checkout-shipping-submit" type="submit" disabled={isCalculatingShipping}>
                      {isCalculatingShipping ? 'Calculando…' : 'Calcular frete'}
                    </button>
                  </span>
                </div>
              </div>
              {cepError ? (
                <p className="checkout-form-error" id="cep-error" role="alert">{cepError}</p>
              ) : (
                <p className="checkout-form-help" id="cep-help">Informe o CEP para ver as opções de envio.</p>
              )}
            </form>

            {shippingError && <p className="checkout-form-error" role="alert">{shippingError}</p>}

            {shippingStepComplete && (
              <div className="checkout-shipping-results" aria-live="polite">
                <p className="checkout-preview-note">Frete estimado. O valor e o prazo podem mudar na confirmação do pedido.</p>
                <fieldset className="checkout-shipping-methods">
                  <legend>Opções de frete estimado</legend>
                  {shippingOptions.map((option, index) => (
                    <label
                      className={`checkout-shipping-method${selectedShipping === index ? ' is-selected' : ''}`}
                      key={`${option.carrier}-${option.service}-${index}`}
                    >
                      <input
                        type="radio"
                        name="shipping-method"
                        value={index}
                        checked={selectedShipping === index}
                        onChange={() => setSelectedShipping(index)}
                      />
                      <span className="checkout-shipping-method-copy">
                        <strong>{option.carrier} · {option.service}</strong>
                        <small>Prazo estimado: {option.deliveryDays} dias</small>
                      </span>
                      <strong className="checkout-shipping-pending">
                        {option.free ? 'Frete grátis' : formatPrice(option.price)}
                      </strong>
                    </label>
                  ))}
                </fieldset>
              </div>
            )}

            {shippingStepComplete && (
              <div className="checkout-address-section" aria-labelledby="address-title">
                <h3 id="address-title">Dados para entrega</h3>
                <p className="checkout-form-help">Usaremos esses dados somente para preparar e entregar seu pedido.</p>
                <div className="checkout-field-grid">
                  <label className="checkout-field checkout-field-full">
                    Nome completo
                    <input type="text" autoComplete="name" value={customerName} onChange={(event) => setCustomerName(event.target.value)} />
                  </label>
                  <label className="checkout-field checkout-field-full">
                    E-mail
                    <input type="email" autoComplete="email" value={customerEmail} onChange={(event) => setCustomerEmail(event.target.value)} />
                  </label>
                  <label className="checkout-field checkout-field-full">
                    Telefone / WhatsApp
                    <input type="tel" autoComplete="tel" value={customerPhone} onChange={(event) => setCustomerPhone(event.target.value)} />
                  </label>
                  <label className="checkout-field checkout-field-full">
                    Rua ou avenida
                    <input type="text" autoComplete="address-line1" value={address.street} onChange={(event) => updateAddress('street', event.target.value)} />
                  </label>
                  <label className="checkout-field">
                    Número
                    <input type="text" value={address.number} onChange={(event) => updateAddress('number', event.target.value)} />
                  </label>
                  <label className="checkout-field">
                    Bairro
                    <input type="text" autoComplete="address-level3" value={address.neighborhood} onChange={(event) => updateAddress('neighborhood', event.target.value)} />
                  </label>
                  <label className="checkout-field">
                    Complemento <span className="checkout-optional">(opcional)</span>
                    <input type="text" autoComplete="address-line2" value={address.complement} onChange={(event) => updateAddress('complement', event.target.value)} />
                  </label>
                  <label className="checkout-field">
                    Cidade
                    <input type="text" autoComplete="address-level2" value={address.city} onChange={(event) => updateAddress('city', event.target.value)} />
                  </label>
                  <DeliveryCepState quotedCep={quotedCep} />
                </div>
              </div>
            )}
          </section>

          <section className="checkout-panel" aria-labelledby="payment-title">
            <h2 id="payment-title">Forma de pagamento</h2>
            <PaymentMethodChoice
              paymentsMode={paymentsMode}
              paymentMethod={paymentMethod}
              onSelect={setPaymentMethod}
              orderTotalCents={orderTotalCents}
              cardLinkMinCents={cardLinkMinCents}
            />

            {paymentMethod === 'pix' && (
              <div className="payment-preview pix-preview" role="status">
                <strong>10% de desconto nas bolsas</strong>
                <p>Frete sem desconto: {formatPrice(shippingCents / 100)}.</p>
                {pixAmounts && <p>Total estimado no Pix: <strong>{formatPrice(pixAmounts.totalCents / 100)}</strong></p>}
              </div>
            )}
            {paymentsError && <p className="checkout-form-error" role="alert">{paymentsError}</p>}
          </section>
        </div>

        <aside className="checkout-panel order-summary" aria-labelledby="summary-title">
          <h2 id="summary-title">Resumo do pedido</h2>
          <ul className="checkout-items">
            {uniqueItems.map(({ product }) => (
              <li className="checkout-item" key={product.id}>
                <img src={product.image} alt={product.imageAlt || product.name} />
                <span className="checkout-item-copy">
                  <strong>{product.name}</strong>
                  <small>{formatPrice(product.price)}</small>
                </span>
                <strong>{formatPrice(product.price)}</strong>
              </li>
            ))}
          </ul>
          <p className="checkout-delivery">
            <strong>Prazo de entrega:</strong>{' '}
            {selectedOption
              ? `${selectedOption.deliveryDays} dias (estimativa)`
              : 'aguardando cotação do frete.'}
          </p>
          <p className="checkout-total"><span>Subtotal</span><strong>{formatPrice(subtotal)}</strong></p>
          <p className="checkout-shipping-note">
            <span>{selectedOption?.free ? 'Frete grátis' : `Frete estimado${selectedOption ? ` · ${selectedOption.carrier}` : ''}`}</span>
            <strong>
              {selectedOption
                ? selectedOption.free ? 'Frete grátis' : formatPrice(selectedOption.price)
                : 'Aguardando CEP'}
            </strong>
          </p>
          {paymentMethod === 'pix' && pixAmounts && (
            <>
              <p className="checkout-total"><span>Desconto Pix nas bolsas</span><strong>−{formatPrice(pixAmounts.discountCents / 100)}</strong></p>
              <p className="checkout-shipping-note"><span>Frete integral</span><strong>{formatPrice(shippingCents / 100)}</strong></p>
            </>
          )}
          {total !== null && <p className="checkout-total checkout-order-total"><span>Total{paymentMethod === 'pix' ? ' no Pix' : ''}</span><strong>{formatPrice(paymentMethod === 'pix' && pixAmounts ? pixAmounts.totalCents / 100 : total)}</strong></p>}
          {paymentsMode && paymentsMode !== 'off' && (
            <button className="primary-action checkout-placeholder" type="button" onClick={handlePayment} disabled={isSubmitting || !paymentMethod || !selectedOption || !customerId}>
              {checkoutButtonLabel(paymentMethod, isSubmitting)}
            </button>
          )}
          <button className="checkout-continue-link" type="button" onClick={onContinueShopping}>
            Continuar comprando
          </button>
        </aside>
      </div>
    </section>
  )
}

export default CheckoutPage
