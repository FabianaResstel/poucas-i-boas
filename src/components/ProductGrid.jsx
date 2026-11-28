import ProductCard from './ProductCard.jsx'

function ProductGrid({ products, onOpenProduct, availabilityMessage = '' }) {
  return (
    <section className="shop-page" id="loja" aria-labelledby="shop-title">
      <div className="shop-intro">
        <h1 id="shop-title">Bolsas feitas à mão</h1>
        <p>Cada peça é única: tecido, crochê e tricô no mesmo desenho.</p>
        {availabilityMessage && <p className="product-status-message" role="alert">{availabilityMessage}</p>}
      </div>

      <div className="product-grid">
        {products.map((product) => (
          <ProductCard key={product.id} product={product} onOpen={onOpenProduct} />
        ))}
      </div>
    </section>
  )
}

export default ProductGrid
