# Public testnet settlement trace

This trace follows fixture 1, Heerenveen vs Cambuur, on the public pre-match sportsbook. Kickoff is scheduled for December 6, 2026 at 11:15 UTC. The LitVM registry permits this fixture's certification from 13:15 UTC. The hosted worker waits for the match feeds to agree on full time and for GenLayer Studio Next to finalize its decision.

| Step | Evidence |
| --- | --- |
| Reserve funding | [LiteForge deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0x8895a047cdad8a1173ee63d9d2b211c1b398538c854bbcb706b405a69ab1f8e6) at block 78301406. The resulting free reserve was 2,000,000,000 zUSDC. |
| Home win Single | [LiteForge ticket 1](https://explorer.testnet.liteforge.zeeve.net/tx/0x6828971ca860190349213142a0d5507284621751bcd88c6ccf76eb02203de38f), 1 zUSDC stake, 1.588235 zUSDC locked return. |
| Draw Single | [LiteForge ticket 2](https://explorer.testnet.liteforge.zeeve.net/tx/0xda0d00fcaaad30738bc9101225c11e1189c9e34c1999ce4c79ae17b9438fb3ae), 1 zUSDC stake, 4.5 zUSDC locked return. |
| Away win Single | [LiteForge ticket 3](https://explorer.testnet.liteforge.zeeve.net/tx/0x12da758808f99786ca80a147d2c84d447063e1de3870528faa22d650f937da4d), 1 zUSDC stake, 4.8 zUSDC locked return. |
| GenLayer resolution and LiteForge certification | Pending the real fixture's final score. |
| Ticket settlement and claim | Pending certification. The bettor's claim calls `settle` and records `BetSettled` and the zUSDC transfer in the same receipt. |

Each outcome has a separate testnet Single so the trace can follow whichever result wins. The hosted worker runs from fixture scheduling through certification. The bettor submits the payout claim from My bets.

## Verify the evidence

Run `npm ci` with Node.js 24, then `node scripts/verify-testnet-trace.mjs`. The script uses the two public testnet RPCs and requires no wallet or keys. It reconstructs the opening reserve from token transfers and the absence of ticket liabilities through the funding block. It also checks transaction calldata, stake transfers, the locked ticket returns, and placement before the betting cutoff.

Once the certification and claim hashes are recorded, the same script checks the successful finalized Studio transaction, the exact fixture identity and stored score, the matching hash and result in the LiteForge certification receipt, and the subsequent winning payout transfer to the original bettor. [Transaction manifest](../deployments/testnet-settlement-trace.json)
