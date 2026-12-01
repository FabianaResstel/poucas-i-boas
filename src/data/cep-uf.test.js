import assert from 'node:assert/strict'
import test from 'node:test'
import { cepToUf, formatCepDisplay } from './cep-uf.js'

test('5K-4b: real CEPs map to the right state (with or without the dash)', () => {
  const cases = [
    ['01310-100', 'SP'], // Av. Paulista, São Paulo
    ['01310100', 'SP'],
    ['19999-999', 'SP'],
    ['20040-020', 'RJ'], // Rio de Janeiro
    ['29000-000', 'ES'], // first ES CEP
    ['29090-030', 'ES'], // Jardim Camburi, Vitória (the store)
    ['29999-999', 'ES'], // last ES CEP
    ['30130-010', 'MG'], // Belo Horizonte
    ['40020-000', 'BA'], // Salvador
    ['50030-230', 'PE'], // Recife
    ['60060-170', 'CE'], // Fortaleza
    ['66010-000', 'PA'], // Belém
    ['68900-073', 'AP'], // Macapá
    ['77001-002', 'TO'], // Palmas
    ['78005-000', 'MT'], // Cuiabá
    ['79002-000', 'MS'], // Campo Grande
    ['80010-000', 'PR'], // Curitiba
    ['88010-400', 'SC'], // Florianópolis
    ['90010-150', 'RS'], // Porto Alegre
  ]
  for (const [cep, uf] of cases) assert.equal(cepToUf(cep), uf, cep)
})

test('5K-4b: split states (DF, GO, AM with RR in the middle, RO)', () => {
  const cases = [
    // DF: 70000-72799 and 73000-73699
    ['70040-010', 'DF'], // Brasília
    ['72799-999', 'DF'],
    ['73000-000', 'DF'],
    ['73699-999', 'DF'],
    // GO: 72800-72999 and 73700-76799
    ['72800-000', 'GO'],
    ['72999-999', 'GO'],
    ['73700-000', 'GO'],
    ['74003-010', 'GO'], // Goiânia
    ['76799-999', 'GO'],
    // AM: 69000-69299 and 69400-69899; RR 69300-69399 in between
    ['69005-010', 'AM'], // Manaus
    ['69299-999', 'AM'],
    ['69300-000', 'RR'],
    ['69301-000', 'RR'], // Boa Vista
    ['69399-999', 'RR'],
    ['69400-000', 'AM'],
    ['69899-999', 'AM'],
    ['69900-000', 'AC'],
    ['69900-062', 'AC'], // Rio Branco
    // RO: 76800-76999
    ['76800-000', 'RO'],
    ['76801-000', 'RO'], // Porto Velho
    ['76999-999', 'RO'],
  ]
  for (const [cep, uf] of cases) assert.equal(cepToUf(cep), uf, cep)
})

test('5K-4b: invalid CEPs give null', () => {
  for (const cep of ['', null, undefined, '1234', '123456789', 'abcde-fgh', '00000-000', '00999-999']) {
    assert.equal(cepToUf(cep), null, String(cep))
  }
  assert.equal(formatCepDisplay('01310100'), '01310-100')
})
