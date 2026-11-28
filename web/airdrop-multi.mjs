import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
const pk = new PublicKey(process.argv[2]);
const rpcs = [
  'https://rpc.ankr.com/solana_devnet',
  'https://solana-devnet.drpc.org',
  'https://devnet.sonic.game',
  'https://solana-devnet.api.onfinality.io/public',
  'https://api.devnet.solana.com',
];
for (const url of rpcs) {
  const c = new Connection(url, 'confirmed');
  for (const sol of [2, 1, 0.5]) {
    try {
      const sig = await Promise.race([c.requestAirdrop(pk, sol * LAMPORTS_PER_SOL), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 15000))]);
      console.log('OK', url, sol, sig);
      break;
    } catch (e) { console.log('x', url, sol, String(e.message).slice(0, 110)); if (!/limit|429|amount/i.test(e.message)) break; }
  }
}
await new Promise((r) => setTimeout(r, 8000));
console.log('saldo', (await new Connection('https://api.devnet.solana.com').getBalance(pk)) / LAMPORTS_PER_SOL);
