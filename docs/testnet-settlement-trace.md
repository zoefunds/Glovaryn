# Public testnet settlement trace

## Fresh reserve funding

Glovaryn starts with a fresh fixture registry, zUSDC token and sportsbook. The treasury supplied 2,000,000,000 test zUSDC in one deposit. At the funding block, the registry contained zero fixtures and the sportsbook contained zero tickets and zero locked payouts. [Funding transaction](https://explorer.testnet.liteforge.zeeve.net/tx/0x393eb426a5a30f4a0fe8a0159a4d7d110f522dbf6804c76992b95ba59764eb25) · [Funding manifest](../deployments/glovaryn-fresh-reserve.json)

## Deployed resolver

Studio Next finalized deployment of the new Glovaryn resolver. It fetches the ESPN match summary and league scoreboard directly, checks both against the on-chain fixture and requests validator agreement. A hosted relay verifies the successful finalized receipt and sends the fixture verdict and exact Studio hash to LitVM. [Resolver deployment](https://explorer-studio-dev.genlayer.com/tx/0xfc68b61b419001d6346257f35a101947068437adc6f9e64846281172e58c1cc8)

The new resolver's test invocation used a reserved fixture ID outside the sportsbook board. It finalized a 2–2 regulation score and returned the expected decisions for a draw, a home win, and combined goals selections. [Fresh resolver test transaction](https://explorer-studio-dev.genlayer.com/tx/0xc245ad694b56f1ca3412f5469065474381639ca3362cdfa53fd27e395ca12c2c)

Run `forge build`, then `node scripts/verify-deployments.mjs` to verify the deployed bytecode, chain settings and exact Studio contract source. `node scripts/verify-testnet-trace.mjs <manifest.json>` verifies a completed fixture trace from its recorded receipts. Both commands read the public testnets without wallet keys.
