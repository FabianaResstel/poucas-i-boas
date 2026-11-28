import { useEffect, useRef, useState } from 'react'
import { formatPrice } from '../data/products.js'
import { getUniqueCartItems } from '../data/cart.js'
import { calculateCheckoutTotal, cartContentsChanged, getEmptyCheckoutMessage, shouldShowCheckoutDetails } from '../data/checkout.js'

const paymentMethods = [
  { id: 'card', label: 'Cartão de crédito', description: 'Pague com seu cartão de crédito.' },
  { id: 'paypal', label: 'PayPal', description: 'Use sua conta PayPal.' },
  { id: 'pix', label: 'Pix', description: 'Pague com Pix.' },
]

const shippingApiUrl = import.meta.env.DEV
  ? 'http://localhost:8787'
  : 'https://poucas-i-boas-api.poucaseboaswebsite.workers.dev'

function formatCep(value) {
  const digits = value.replace(/\D/g, '').slice(0, 8)
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits
}

function CheckoutPage({ items, customerId, reservationCountdown, reservationExpiresSoon, reservationNotice, onDismissReservationNotice, onReservationInvalid, onBackToCart, onContinueShopping }) {
  const uniqueItems = getUniqueCartItems(items)
  const itemIds = uniqueItems.map(({ product }) => product.id)
  const itemIdsKey = itemIds.join('\u0000')
  const previousItemIds = useRef(itemIds)
  const quoteRequestId = useRef(0)
  const [paymentMethod, setPaymentMethod] = useState(null)
  const [cep, setCep] = useState('')
  const [cepError, setCepError] = useState('')
  const [shippingStepComplete, setShippingStepComplete] = useState(false)
  const [selectedShipping, setSelectedShipping] = useState(null)
  const [shippingOptions, setShippingOptions] = useState([])
  const [shippingError, setShippingError] = useState('')
  const [isCalculatingShipping, setIsCalculatingShipping] = useState(false)
  const subtotal = uniqueItems.reduce((sum, item) => sum + item.product.price, 0)
  const selectedOption = selectedShipping == null ? null : shippingOptions[selectedShipping]
  const total = calculateCheckoutTotal(subtotal, selectedOption)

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
      setShippingStepComplete(true)
    } catch (error) {
      if (currentRequestId === quoteRequestId.current) setShippingError(error.message || 'frete indisponível')
    } finally {
      if (currentRequestId === quoteRequestId.current) setIsCalculatingShipping(false)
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
        <p>Esta é uma prévia da experiência de compra. Nenhum pagamento será processado.</p>
      </div>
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
                <p className="checkout-form-help">Preencha o endereço onde deseja receber o pedido.</p>
                <div className="checkout-field-grid">
                  <label className="checkout-field checkout-field-full">
                    Nome completo
                    <input type="text" autoComplete="name" placeholder="Seu nome" />
                  </label>
                  <label className="checkout-field checkout-field-full">
                    Endereço e número
                    <input type="text" autoComplete="street-address" placeholder="Rua, avenida e número" />
                  </label>
                  <label className="checkout-field">
                    Bairro
                    <input type="text" autoComplete="address-level3" placeholder="Seu bairro" />
                  </label>
                  <label className="checkout-field">
                    Complemento <span className="checkout-optional">(opcional)</span>
                    <input type="text" autoComplete="address-line2" placeholder="Apto, bloco..." />
                  </label>
                  <label className="checkout-field checkout-field-full">
                    Cidade / UF
                    <input type="text" autoComplete="address-level2" placeholder="Cidade / Estado" />
                  </label>
                </div>
              </div>
            )}
          </section>

          <section className="checkout-panel" aria-labelledby="payment-title">
            <h2 id="payment-title">Forma de pagamento</h2>
            <div className="payment-method-list">
              {paymentMethods.map((method) => (
                <label
                  className={`payment-method${paymentMethod === method.id ? ' is-selected' : ''}`}
                  key={method.id}
                >
                  <input
                    type="radio"
                    name="payment-method"
                    value={method.id}
                    checked={paymentMethod === method.id}
                    onChange={() => setPaymentMethod(method.id)}
                  />
                  <span>
                    <strong>{method.label}</strong>
                    <small>{method.description}</small>
                  </span>
                </label>
              ))}
            </div>

            {paymentMethod === 'card' && (
              <div className="payment-preview" aria-label="Prévia dos dados do cartão">
                <label className="checkout-field checkout-field-full">
                  Nome no cartão
                  <input type="text" autoComplete="off" placeholder="Como aparece no cartão" />
                </label>
                <label className="checkout-field checkout-field-full">
                  Número do cartão
                  <input type="text" inputMode="numeric" autoComplete="off" placeholder="0000 0000 0000 0000" />
                </label>
                <div className="checkout-field-grid">
                  <label className="checkout-field">
                    Validade
                    <input type="text" inputMode="numeric" autoComplete="off" placeholder="MM/AA" />
                  </label>
                  <label className="checkout-field">
                    Código de segurança
                    <input type="text" inputMode="numeric" autoComplete="off" placeholder="CVV" />
                  </label>
                </div>
              </div>
            )}

            {paymentMethod === 'paypal' && (
              <div className="payment-preview payment-provider-preview" role="status">
                <strong>PayPal</strong>
                <p>Você poderá entrar na sua conta PayPal quando essa forma de pagamento estiver disponível.</p>
              </div>
            )}

            {paymentMethod === 'pix' && (
              <div className="payment-preview pix-preview" role="status">
                <div className="pix-code-placeholder" aria-hidden="true">PIX</div>
                <p>O código ou QR Code Pix será exibido aqui quando essa forma de pagamento estiver disponível.</p>
              </div>
            )}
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
          {total !== null && <p className="checkout-total checkout-order-total"><span>Total</span><strong>{formatPrice(total)}</strong></p>}
          <button className="primary-action checkout-placeholder" type="button" disabled>
            Formas de pagamento em breve
          </button>
          <button className="checkout-continue-link" type="button" onClick={onContinueShopping}>
            Continuar comprando
          </button>
        </aside>
      </div>
    </section>
  )
}

export default CheckoutPage
