// 5K-4b: Header/footer navigation from pages that have their own URL
// (/pedido/..., /checkout/success, /checkout/cancel, policy pages).
// Those pages win over `activePage` in App.jsx, so the header must leave them first,
// exactly like "Voltar para a loja" does: URL back to "/", order route and policy page cleared.
export function planHeaderNavigation(page, { customerRoute = null, policyPage = null } = {}) {
  const leavesOwnUrl = Boolean(customerRoute || policyPage)
  return {
    pushUrl: leavesOwnUrl ? '/' : null,
    customerRoute: null,
    policyPage: null,
    activePage: page,
  }
}
