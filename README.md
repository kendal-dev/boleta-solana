# Boleta: grain receipts that nobody can erase

**Dev3pack Global Hackathon 2026 · Solana track · Build station: Santa Cruz, Bolivia**

> In October 2026, more than 100 soybean farmers in Santa Cruz, Bolivia delivered more than 6,000 t of soy to a grain silo (Silos Pilcomayo) and were never paid: more than Bs 50 million (≈ USD 7 million). Their only proof was a paper slip issued by the silo itself. ([CAO, 26/10/2026](https://cao.org.bo/2026/10/26/cao-respalda-a-mas-de-100-productores-de-soya-afectados-por-presunta-estafa/))

**Boleta** turns every truck that unloads at a silo into an on-chain receipt on Solana:

1. **The silo publishes its terms once** (capacity, moisture table, impurity tolerance). They can't be changed later.
2. **Each truck gets a receipt (a "boleta").** The program, not the operator, computes the moisture discount using Bolivia's public INSA table for soy (13.0 % base, no discount up to 13.5 %). Going from 13.5 % to 13.6 % moisture removes 207 kg from a 30 t truck: that's exactly the number operators can fudge on paper.
3. **What the silo owes is public, and capped by its capacity.** The program rejects any receipt that would make the silo owe more grain than it can physically hold: a built-in proof-of-reserves check.
4. **Farmers can endorse a receipt** to a bank or credit cooperative as collateral, so they don't have to sell at harvest-time prices (Bolivian soy: Bs 4,500/t market vs. > Bs 5,000/t farmers need, [La Razón, 11/11/2026](https://larazon.bo/economia-y-empresa/2026/11/11/anapo-advierte-que-la-falta-de-capital-puede-reducir-hasta-30-la-produccion-de-soya/)).
5. **Payment closes in two steps.** The silo says "I paid"; the debt only disappears when the receipt holder confirms. A silo can no longer claim it paid on its own.

Anyone can verify a receipt by scanning its QR: no account, no permission from the silo.

## Demo

- Live app: https://kendal-dev.github.io/boleta-solana/ (runs in **simulation mode** until the program is deployed: the same program logic, executed in the browser on byte-identical accounts)
- Demo video (< 3 min): `<VIDEO_LINK>`
- Program: compiles in Solana Playground (Anchor). ⚠️ Not yet deployed to devnet: we could not get devnet SOL during the hackathon (the public RPC faucet is closed). Open the app with `?program=<address>` once deployed.

The app ships with three demo wallets that live in your browser (silo, farmer, bank), so a judge can run the full flow in two minutes with no wallet extension:

1. **Acopio** → "Recibir 0,05 SOL de prueba" (a devnet-only demo faucet wallet, since the public devnet RPC faucet is closed) → register the silo → weigh a truck → issue the receipt.
2. **Productor** → "Recibir 0,05 SOL de prueba" → see the receipt + QR → endorse it to the bank.
3. **Acopio** → "Declarar pago". **Banco** → "Sí, me pagaron" (or "No me pagaron eso" → the debt stays public).
4. **Verificar** → paste or scan the receipt → authenticity + the silo's live solvency.

## How it works

```
program/src/lib.rs   Anchor program (Rust)
  init_silo          PDA ["silo", authority]: public, immutable terms
  issue_receipt      PDA ["receipt", silo, n]: on-chain moisture/impurity math, capacity check
  transfer_receipt   endorsement by the current holder
  mark_paid          silo declares a payment  → status PaymentPending
  confirm_payment    holder confirms          → status Settled, silo debt decreases
  reject_payment     holder disputes          → back to Active, debt stays public

web/                 Vite + @solana/web3.js, no framework
  src/codec.js       hand-written Anchor encoding (discriminators, borsh), PDAs, and the same discount math as the program
  src/main.js        UI: silo, farmer, bank and public verification views, QR codes
  test/              node:test: math matches the INSA table row by row, encoding matches Anchor
```

Design choices:

- **Integer math only.** Discounts are stored in ppm; moisture uses the drying formula `(H − base) / (100 − base)`, which reproduces the INSA table (13.6 % → 0.69 %, 14 % → 1.15 %, 18 % → 5.75 %, 25 % → 13.79 %). The JS client mirrors it exactly and is tested against the table.
- **The farmer doesn't need a wallet to receive a receipt.** The silo issues it to the farmer's public key. The farmer only signs to endorse it or to confirm a payment.
- **Terms are immutable** on purpose: changing the moisture table mid-harvest is one of the ways farmers lose weight.

## Run locally

```bash
cd web
npm install
npm test          # 9 tests: INSA table, encoding, account layouts
npm run dev       # http://localhost:5174/?program=<PROGRAM_ID>
```

The program was built and deployed with [Solana Playground](https://beta.solpg.io) (Anchor). Paste `program/src/lib.rs`, run `build`, then `deploy` on devnet.

## What's real and what isn't (yet)

- ✅ The moisture table (INSA, Bolivia's public crop-insurance manual, Annex 6, soy), the Silos Pilcomayo case and the soy prices are real and sourced above.
- ⚠️ Impurity discounts have no public Bolivian table (NB 313008:2006 is paywalled), so each silo publishes its own tolerance. The 1-to-1 discount above tolerance is a simplification.
- ⚠️ This is a devnet prototype. We haven't piloted it with a real silo. The next step is one medium-sized silo in Santa Cruz (the segment that still writes weights by hand) and one credit cooperative willing to lend against endorsed receipts.
- ⚠️ A receipt proves what the silo *declared* at the scale. It doesn't stop a silo from lying at the scale, but it does stop it from erasing or rewriting the record afterwards, and from claiming a payment the farmer didn't receive.

## Built during the hackathon

All code in this repository was written between 27 and 29 November 2026 for the Dev3pack Global Hackathon. AI tools were used while writing it.

---

## En español

**Boleta** convierte cada camión que descarga en un acopio en una boleta en Solana. El descuento por humedad lo calcula el programa con la tabla pública del INSA. La deuda del acopio es pública y no puede pasar su capacidad. El productor puede endosar la boleta a un banco como garantía. El pago solo se cierra cuando el tenedor confirma. Nace del caso de Silos Pilcomayo (Santa Cruz, octubre de 2026): más de 100 productores, más de 6.000 t, más de Bs 50 millones sin cobrar, y como única prueba un papel del propio acopio.
