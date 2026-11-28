# Melhorias — poucas boas bolsas

## Peça única (cada bolsa é única)
- [ ] Máximo 1 unidade por bolsa no carrinho
- [ ] Não deixar adicionar a mesma bolsa duas vezes
- [ ] Marcar a bolsa como vendida depois da compra

## Outras melhorias
- [ ] Janela da bolsa (popup ao clicar numa bolsa): depois de clicar em
      "Adicionar ao carrinho", mostrar a confirmação "Item adicionado ao carrinho".
      Junto dessa confirmação, mostrar duas opções:
      - "Ver carrinho" (manter o link que já existe)
      - "Continuar comprando" (novo botão/link que fecha a janela e deixa o
        cliente na loja)
      O cliente também pode fechar a janela pelo X, como já funciona hoje.
- [x] Carrinho reservado por 12 horas:
      - Manter as bolsas no carrinho mesmo se o cliente atualizar a página
        ou fechar e voltar ao site.
      - Reservar cada bolsa do carrinho por 12 horas: enquanto estiver
        reservada, outro cliente não pode comprá-la (precisa ser controlado
        no servidor/Worker, porque cada bolsa é peça única).
      - Mostrar ao cliente quanto tempo ainda tem para finalizar o pedido
        (ex.: "Sua bolsa está reservada por 11h 42min").
      - Depois de 12 horas sem finalizar, a bolsa sai do carrinho e volta
        a ficar disponível na loja.
      - Reservas são controladas pelo Worker em D1, limitadas a 5 por navegador
        e 10 por IP (armazenado como hash), e restauradas do servidor.
- [ ] 

## Feitas
- [x] Cotação de frete Frenet (PAC + Sedex), PAC grátis com 2+ bolsas
- [x] Novo texto do frete no carrinho
