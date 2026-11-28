import { useEffect, useRef } from 'react'
import { formatPrice } from '../data/products.js'
import { getUniqueCartItems } from '../data/cart.js'

function CartDialog({ items, reservationCountdown, reservationExpiresSoon, reservationNotice, onDismissReservationNotice, onClose, onRemove, onContinueShopping, onCheckout }) {
  const dialogRef = useRef(null)
  const uniqueItems = getUniqueCartItems(items)
  const subtotal = uniqueItems.reduce((sum, item) => sum + item.product.price, 0)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
    return () => {
      if (dialog?.open) dialog.close()
    }
  }, [])

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog cart-dialog"
      aria-labelledby="cart-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <button className="dialog-close" type="button" onClick={onClose} aria-label="Fechar carrinho">×</button>
      <p className="dialog-eyebrow">Suas escolhas</p>
      <h2 id="cart-title">Carrinho</h2>
      {uniqueItems.length > 0 && reservationExpiresSoon && (
        <p className="cart-reservation-warning" role="status">Sua reserva expira em breve. Finalize a compra para garantir sua bolsa.</p>
      )}
      {uniqueItems.length > 0 && reservationCountdown && (
        <p className="cart-reservation-countdown" role="timer">Seus itens estão reservados por {reservationCountdown}</p>
      )}
      {reservationNotice && (
        <div className="cart-reservation-notice" role="status">
          <span>{reservationNotice}</span>
          <button className="text-action" type="button" onClick={onDismissReservationNotice}>Entendi</button>
        </div>
      )}

      {uniqueItems.length === 0 ? (
        <p className="empty-cart">Seu carrinho está vazio.</p>
      ) : (
        <>
          <ul className="cart-items">
            {uniqueItems.map(({ product }) => (
              <li className="cart-item" key={product.id}>
                <img src={product.image} alt="" />
                <div className="cart-item-copy">
                  <h3>{product.name}</h3>
                  <p>{formatPrice(product.price)}</p>
                </div>
                <button className="remove-item" type="button" onClick={() => onRemove(product.id)}>
                  Remover
                </button>
              </li>
            ))}
          </ul>
          <p className="cart-subtotal"><span>Subtotal</span><strong>{formatPrice(subtotal)}</strong></p>
          <p className="cart-shipping-promo" role="status">Frete calculado no checkout.</p>
          <button className="primary-action cart-checkout-action" type="button" onClick={onCheckout}>
            Continuar para pagamento
          </button>
        </>
      )}

      <button className="primary-action" type="button" onClick={onContinueShopping}>
        Continuar comprando
      </button>
    </dialog>
  )
}

export default CartDialog
