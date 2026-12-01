// All store data and policy texts used by the site footer and the policy pages.
// Edit this file to change them. Anything still marked "[PREENCHER: ...]" must be
// filled in before the site goes live (see the 5I checklist in docs/task5-progress.md).

const whatsappNumber = '5527995055326'

export const storeInfo = {
  name: 'Poucas i Boas Bolsas',
  tagline: 'Peças únicas, feitas à mão, uma a uma, pela própria artista.',
  // One field, so it is easy to change in one place.
  // Shown once, in the footer's bottom bar.
  address: 'Jardim Camburi, Vitória/ES – CEP 29090-030',
  email: 'poucaseboaswebsite@gmail.com',
  whatsapp: {
    number: whatsappNumber,
    display: '(27) 99505-5326',
    url: `https://wa.me/${whatsappNumber}`,
  },
  instagram: {
    handle: '@poucasiboasbolsas',
    url: 'https://instagram.com/poucasiboasbolsas',
  },
  // Card link ("Cartão em até 3x sem juros") is on: the 5K hand check passed on 2026-12-01.
  // When false, only Pix shows in the footer.
  cardEnabled: true,
  payments: {
    pix: 'Pix',
    card: 'Cartão de crédito em até 3x sem juros (link seguro PagBank ou Ton, enviado pelo WhatsApp)',
  },
  developer: {
    name: 'Fabiana Resstel',
    url: 'https://fabianaresstel-portfolio.netlify.app',
  },
}

const contactLine = `pelo WhatsApp ${storeInfo.whatsapp.display} ou pelo e-mail ${storeInfo.email}`

// Each policy page: path (URL), title, short description (for the browser tab / search),
// and sections with a heading, paragraphs and optional bullet items.
export const policies = [
  {
    slug: 'envio',
    path: '/politica-de-envio',
    title: 'Política de envio',
    description: 'Como enviamos as bolsas da Poucas i Boas Bolsas: Correios PAC ou SEDEX, prazos e frete grátis.',
    sections: [
      {
        heading: 'Como enviamos',
        paragraphs: [
          'Enviamos todas as bolsas pelos Correios, nas modalidades PAC ou SEDEX. Você escolhe a opção que preferir no momento da compra, e o valor e o prazo estimado aparecem antes de finalizar o pedido.',
        ],
      },
      {
        heading: 'Prazo de postagem',
        paragraphs: [
          'Sua bolsa é postada em até 24 horas após a confirmação do pagamento. O prazo de entrega dos Correios começa a contar a partir da postagem.',
        ],
      },
      {
        heading: 'Frete grátis',
        paragraphs: [
          'Na compra de 2 bolsas ou mais, o frete PAC é grátis. O SEDEX continua sendo cobrado normalmente.',
        ],
      },
      {
        heading: 'Acompanhamento',
        paragraphs: [
          `Depois da postagem, enviamos o código de rastreio para você acompanhar a entrega. Se tiver qualquer dúvida, fale com a gente ${contactLine}.`,
        ],
      },
    ],
  },
  {
    slug: 'trocas',
    path: '/trocas-e-devolucoes',
    title: 'Trocas e devoluções',
    description: 'Como funcionam as trocas e devoluções das bolsas feitas à mão da Poucas i Boas Bolsas.',
    sections: [
      {
        heading: 'Peças únicas, feitas à mão',
        paragraphs: [
          'Cada bolsa é única, feita à mão, uma a uma, pela própria artista, com muito amor e cuidado. Pequenas variações de cor, ponto ou acabamento são a marca do trabalho artesanal e não são defeito.',
          'Antes do envio, toda bolsa passa por um rigoroso controle de qualidade.',
        ],
      },
      {
        heading: 'Trocas por defeito',
        paragraphs: [
          `As trocas são feitas em caso de defeito. Se a sua bolsa chegar com algum problema, fale com a gente ${contactLine} em até 7 dias depois de receber a bolsa, enviando fotos. Vamos resolver com todo o carinho.`,
          'E pode ficar tranquila: quando houver defeito, o frete da troca fica por nossa conta.',
        ],
      },
      {
        heading: 'Peças personalizadas ou sob encomenda',
        paragraphs: [
          'Peças personalizadas ou feitas sob encomenda não têm troca por gosto ou tamanho, salvo defeito.',
        ],
      },
      {
        heading: 'Cuidados com a sua bolsa',
        items: [
          'Lave à mão, com sabão neutro ou sabão de coco.',
          'Não deixe de molho e não torça.',
          'Seque na horizontal (deitada), à sombra, longe do sol.',
          'Guarde em local seco e arejado.',
        ],
      },
      {
        paragraphs: ['Esta política não afasta os direitos previstos no Código de Defesa do Consumidor.'],
      },
    ],
  },
  {
    slug: 'termos',
    path: '/termos-e-condicoes',
    title: 'Termos e condições',
    description: 'Termos e condições de compra no site da Poucas i Boas Bolsas.',
    sections: [
      {
        heading: 'Sobre a loja',
        paragraphs: [
          `Este site é da ${storeInfo.name}. Vendemos bolsas artesanais, feitas à mão, em peças únicas.`,
        ],
      },
      {
        heading: 'Produtos e preços',
        paragraphs: [
          'As fotos mostram a peça real, mas as cores podem variar um pouco de acordo com a tela. Como cada bolsa é única, a disponibilidade é confirmada no momento da compra.',
          'Os preços estão em reais (R$). O valor do frete é calculado no checkout, antes do pagamento.',
        ],
      },
      {
        heading: 'Reserva e pagamento',
        paragraphs: [
          'Ao adicionar uma bolsa ao carrinho, ela fica reservada para você por um tempo limitado. O pedido só é confirmado depois que o pagamento é aprovado.',
          'Você pode pagar com Pix ou com cartão de crédito em até 3x sem juros. No cartão, enviamos um link de pagamento seguro (PagBank ou Ton) pelo WhatsApp. Depois de finalizar o pedido, a bolsa fica reservada por até 24 horas, e o pedido é confirmado depois que o pagamento é aprovado.',
        ],
      },
      {
        heading: 'Envio, trocas e privacidade',
        paragraphs: [
          'O envio, as trocas e o uso dos seus dados seguem a Política de envio, a página de Trocas e devoluções e a Política de privacidade deste site.',
        ],
      },
      {
        heading: 'Contato',
        paragraphs: [`Fale com a gente ${contactLine}.`],
      },
    ],
  },
  {
    slug: 'privacidade',
    path: '/politica-de-privacidade',
    title: 'Política de privacidade',
    description: 'Como a Poucas i Boas Bolsas cuida dos seus dados pessoais, de acordo com a LGPD.',
    sections: [
      {
        heading: 'Quais dados coletamos',
        paragraphs: [
          'Coletamos apenas os dados necessários para o seu pedido e a entrega: nome, contato (e-mail e telefone) e endereço.',
          'O site também guarda no seu navegador um código anônimo para manter as bolsas do seu carrinho reservadas.',
        ],
      },
      {
        heading: 'Como usamos os seus dados',
        paragraphs: [
          'Usamos os seus dados somente para processar o pagamento, enviar a sua bolsa e falar com você sobre o pedido. Compartilhamos o necessário apenas com quem faz parte da compra, como os Correios e o meio de pagamento.',
          'Se você escolher pagar com cartão, usamos o seu número de WhatsApp para enviar o link de pagamento.',
        ],
      },
      {
        heading: 'Não vendemos os seus dados',
        paragraphs: ['Nunca vendemos nem alugamos os seus dados pessoais.'],
      },
      {
        heading: 'Seus direitos (LGPD)',
        paragraphs: [
          `De acordo com a Lei Geral de Proteção de Dados (LGPD), você pode pedir para ver, corrigir ou apagar os seus dados a qualquer momento. Basta enviar um e-mail para ${storeInfo.email}.`,
        ],
      },
    ],
  },
]

export function findPolicyByPath(pathname) {
  const clean = pathname.replace(/\/+$/, '') || '/'
  return policies.find((policy) => policy.path === clean) ?? null
}
