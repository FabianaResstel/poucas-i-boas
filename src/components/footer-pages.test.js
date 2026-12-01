import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { findPolicyByPath, policies, storeInfo } from '../content/storeInfo.js'

// Vite (already a project dependency) loads the real .jsx components in Node; nothing listens on a port.
let vite
let SiteFooter
let PolicyPage

before(async () => {
  vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, ws: false },
  })
  SiteFooter = (await vite.ssrLoadModule('/src/components/SiteFooter.jsx')).default
  PolicyPage = (await vite.ssrLoadModule('/src/components/PolicyPage.jsx')).default
})

after(async () => {
  await vite?.close()
})

function html(component, props) {
  return renderToStaticMarkup(createElement(component, props))
}

const cpfOrCnpj = /\bCPF\b|\bCNPJ\b|\d{3}\.\d{3}\.\d{3}-\d{2}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/i

test('footer shows Sobre mim, the 4 policy links, Instagram, WhatsApp and the e-mail', () => {
  const markup = html(SiteFooter, {})
  assert.match(markup, /<footer/)
  assert.match(markup, />Sobre mim<\/a>/)
  assert.equal(policies.length, 4)
  for (const policy of policies) {
    assert.ok(markup.includes(`href="${policy.path}"`), `link to ${policy.path}`)
    assert.ok(markup.includes(`>${policy.title}</a>`), `label ${policy.title}`)
  }
  assert.ok(markup.includes('href="https://instagram.com/poucasiboasbolsas"'))
  assert.match(markup, /Siga no Instagram/)
  assert.ok(markup.includes('href="https://wa.me/5527995055326"'))
  assert.match(markup, /aria-label="Fale com a Poucas i Boas Bolsas pelo WhatsApp"/)
  assert.match(markup, /aria-label="Instagram @poucasiboasbolsas"/)
  assert.ok(markup.includes('href="mailto:poucaseboaswebsite@gmail.com"'))
  assert.match(markup, /role="img" aria-label="WhatsApp"/)
  assert.match(markup, /role="img" aria-label="E-mail"/)
  assert.match(markup, /Site desenvolvido por <a href="https:\/\/fabianaresstel-portfolio\.netlify\.app"[^>]*>Fabiana Resstel<\/a>/)
  assert.doesNotMatch(markup, /Site por /)
})

test('Pix payment card uses the downloaded Pix logo as an image with alt text', async () => {
  const markup = html(SiteFooter, {})
  assert.match(markup, /<img class="payment-logo" src="\/pix-logo.svg" alt="Pix" width="22" height="22"\/>/)
  const svg = await readFile(new URL('../../public/pix-logo.svg', import.meta.url), 'utf8')
  assert.match(svg, /viewBox="0 0 24 24"/)
  assert.match(svg, /fill="#77B6A8"/)
  assert.doesNotMatch(svg, /<script|on\w+=/i)
})

function sectionOf(markup, className) {
  const start = markup.indexOf(className)
  assert.ok(start >= 0, className)
  return markup.slice(start, markup.indexOf('</section>', start))
}

test('footer has no "horário" or "WhatsApp:" / "E-mail:" text labels', () => {
  const markup = html(SiteFooter, {})
  assert.doesNotMatch(markup, /hor[áa]rio/i)
  assert.doesNotMatch(markup, /WhatsApp:|E-mail:/i)
  assert.doesNotMatch(markup, /PREENCHER/)
  assert.equal('hours' in storeInfo, false)
})

test('address appears once, in the bottom bar only, without the street name', () => {
  const markup = html(SiteFooter, {})
  assert.equal(storeInfo.address, 'Jardim Camburi, Vitória/ES – CEP 29090-030')
  assert.equal(markup.split(storeInfo.address).length - 1, 1)
  const bottom = markup.slice(markup.indexOf('footer-bottom'))
  assert.ok(bottom.includes(storeInfo.address))
  assert.doesNotMatch(markup, /Rua Antonio/)
  // Policy pages don't repeat it, so it shows once on any page.
  for (const policy of policies) {
    const page = html(PolicyPage, { policy })
    assert.ok(!page.includes(storeInfo.address), policy.title)
    assert.doesNotMatch(page, /Rua Antonio/)
  }
})

test('"Siga no Instagram" sits in the Redes sociais column, under the round icons', () => {
  const markup = html(SiteFooter, {})
  const social = sectionOf(markup, 'footer-social-column')
  assert.match(social, /Redes sociais/)
  assert.ok(social.indexOf('footer-icon-button') < social.indexOf('Siga no Instagram'))
  assert.equal(markup.split('Siga no Instagram').length - 1, 1)
  assert.doesNotMatch(sectionOf(markup, 'footer-brand'), /Siga no Instagram/)
})

test('Trocas page: quality control, defect rule, care tips, no "arrependimento"', () => {
  const trocas = policies.find((policy) => policy.slug === 'trocas')
  const markup = html(PolicyPage, { policy: trocas })
  assert.match(markup, /controle de qualidade/)
  assert.match(markup, /7 dias/)
  assert.match(markup, /com fotos|enviando fotos/)
  assert.match(markup, /sabão de coco/)
  assert.match(markup, /o frete da troca fica por nossa conta/)
  assert.doesNotMatch(markup, /por conta do cliente/)
  assert.match(markup, /Esta política não afasta os direitos previstos no Código de Defesa do Consumidor\./)
  assert.doesNotMatch(markup, /arrependimento/i)
  assert.doesNotMatch(markup, /\bsomente\b|\bapenas\b/i)
})

test('card payment text is hidden when cardEnabled is false and shown when true', () => {
  const off = html(SiteFooter, { info: { ...storeInfo, cardEnabled: false } })
  assert.match(off, />Pix</)
  assert.doesNotMatch(off, /Cartão de crédito/)

  const on = html(SiteFooter, { info: { ...storeInfo, cardEnabled: true } })
  assert.match(on, />Pix</)
  assert.match(on, /Cartão de crédito em até 3x/)
})

test('the shipped storeInfo has cardEnabled true (5K hand check passed) and the default footer shows the card text', () => {
  assert.equal(storeInfo.cardEnabled, true)
  const footer = html(SiteFooter, {})
  assert.match(footer, />Pix</)
  assert.ok(footer.includes('Cartão de crédito em até 3x sem juros (link seguro PagBank ou Ton, enviado pelo WhatsApp)'))
})

test('5K: footer card text, Termos and Privacidade mention the PagBank/Ton link; no Stripe; Trocas has no refund line', () => {
  const footer = html(SiteFooter, { info: { ...storeInfo, cardEnabled: true } })
  assert.ok(footer.includes('Cartão de crédito em até 3x sem juros (link seguro PagBank ou Ton, enviado pelo WhatsApp)'))

  const page = (slug) => html(PolicyPage, { policy: policies.find((policy) => policy.slug === slug) })
  const termos = page('termos')
  assert.match(termos, /Pix ou com cartão de crédito em até 3x sem juros/)
  assert.match(termos, /link de pagamento seguro \(PagBank ou Ton\) pelo WhatsApp/)
  assert.match(termos, /reservada por até 24 horas/)
  assert.match(termos, /confirmado depois que o pagamento é aprovado/)
  assert.match(page('privacidade'), /usamos o seu número de WhatsApp para enviar o link de pagamento/)

  const trocas = page('trocas')
  assert.doesNotMatch(trocas, /reembolso|estorno|devolução do valor|PagBank|cartão/i)

  for (const markup of [footer, html(SiteFooter, {}), ...policies.map((policy) => html(PolicyPage, { policy }))]) {
    assert.doesNotMatch(markup, /stripe/i)
  }
})

test('each policy page renders its title and is found by its URL', () => {
  for (const policy of policies) {
    const markup = html(PolicyPage, { policy })
    assert.ok(markup.includes(`<h1 id="policy-title">${policy.title}</h1>`), policy.title)
    assert.equal(findPolicyByPath(policy.path), policy)
    assert.equal(findPolicyByPath(`${policy.path}/`), policy)
  }
  assert.equal(findPolicyByPath('/'), null)
  assert.equal(findPolicyByPath('/pedido/abc'), null)
})

test('no CPF or CNPJ text appears in the footer or policy pages', () => {
  const pages = [html(SiteFooter, {}), html(SiteFooter, { info: { ...storeInfo, cardEnabled: true } })]
  for (const policy of policies) pages.push(html(PolicyPage, { policy }))
  for (const markup of pages) assert.doesNotMatch(markup, cpfOrCnpj)
})

test('Netlify redirects serve the app for each policy URL', async () => {
  const redirects = await readFile(new URL('../../public/_redirects', import.meta.url), 'utf8')
  for (const policy of policies) {
    assert.match(redirects, new RegExp(`^${policy.path}\\s+/index\\.html\\s+200$`, 'm'), policy.path)
  }
})
