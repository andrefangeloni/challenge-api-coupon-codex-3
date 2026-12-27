# API de cupons

A API usa Fastify, TypeScript e o SQLite nativo do **Node.js 24+**. Execute os comandos na pasta do projeto.

```sh
npm ci
npm test
npm start
```

A API escuta em `http://127.0.0.1:3000` e cria `./coupons.sqlite` na primeira execução. Para mudar a porta ou o arquivo, use `PORT=4000 DB_PATH=./loja.sqlite npm start`. Os testes usam bancos isolados.

## Exemplo de resgate

Em outro terminal, cadastre dois cupons e aplique ambos a uma compra de R$ 100,00.

```sh
api=http://127.0.0.1:3000
curl -i "$api/coupons" -H 'Content-Type: application/json' \
  -d '{"code":"P10","type":"percentage","value":10,"expiresAt":"2099-01-01T00:00:00Z","maxUses":100,"maxUsesPerUser":1}'

curl -i "$api/coupons" -H 'Content-Type: application/json' \
  -d '{"code":"MENOS5","type":"fixed","value":500,"expiresAt":"2099-01-01T00:00:00Z","maxUses":50,"maxUsesPerUser":2}'

curl -i "$api/redemptions" -H 'Content-Type: application/json' \
  -d '{"userId":"ana","codes":["MENOS5","P10"],"totalCents":10000}'
```

O resgate retorna `201`, `discountCents: 1500` e `finalCents: 8500`. Consulte o comprovante em `GET /redemptions/:id` pelo endereço do cabeçalho `Location`. Use `GET /coupons/P10` para consultar o cupom e seu contador `uses`.

## Regras

- Envie de 1 a 100 códigos distintos no mesmo resgate. Cada código aceita até 64 letras ASCII, dígitos, `_` ou `-`. Maiúsculas e minúsculas são equivalentes.
- Valores monetários são inteiros em centavos. Aplica-se no máximo um `percentage` (inteiro de 1 a 100) sobre o total original, arredondando meio centavo para cima. Depois entram os `fixed` positivos. O total final mínimo é zero.
- `expiresAt` é um instante ISO 8601 futuro com fuso e precisão de até milissegundos. No instante indicado o cupom já expirou.
- Cada resgate bem-sucedido consome um uso de cada código, mesmo com total zero. `BEGIN IMMEDIATE` reserva a escrita antes de verificar os limites. A mesma transação atualiza os contadores e grava o comprovante. Qualquer falha desfaz o lote.

A API retorna `400` para entrada inválida, `404` para recurso inexistente e `409` para código já cadastrado, expiração, limites ou combinação proibida. Se a escrita permanecer bloqueada por 5 s, retorna `503`.

A API local recebe `userId` e `totalCents` de quem faz a chamada. Em produção, obtenha esses dados da sessão autenticada e do pedido no servidor.
