// Dirección del programa desplegado en devnet. Se cambia después de `deploy` en Solana Playground.
// También se puede pasar en la URL: ?program=<dirección>
export const DEFAULT_PROGRAM_ID = '11111111111111111111111111111111';
export const RPC_URL = 'https://api.devnet.solana.com';
export const CLUSTER = 'devnet';

// Precio de referencia de la soya: Bs 4.500 por tonelada (La Razón, 11/11/2026, ANAPO Filial Norte).
export const PRICE_BS_PER_TON = 4500;

// Términos INSA para soya (manual del seguro agrícola, Anexo 6): base 13,0 %, sin descuento hasta 13,5 %.
export const INSA_SOY = { humidityBaseBp: 1300, humidityToleranceBp: 1350 };

export const CROPS = ['Soya', 'Maíz', 'Sorgo', 'Trigo', 'Girasol', 'Arroz'];
