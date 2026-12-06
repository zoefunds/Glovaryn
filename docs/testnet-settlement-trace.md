# Public testnet settlement trace

Both traces follow Heerenveen vs Cambuur on the December 6, 2026 kickoff at 11:15 UTC. Glovaryn's registry permits certification from 12:45 UTC. The earlier registry permits certification from 13:15 UTC. The hosted worker waits for the match feeds to agree on full time and for GenLayer Studio Next to finalize its decision.

## Glovaryn contracts

| Step | Evidence |
| --- | --- |
| Reserve funding | [LiteForge deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0xc4cbc5efa0dc89eeb4a14e21b49945a1a28136c7a135862f4edcd93312711b9f). The resulting free reserve was 2,000,000,000 zUSDC. |
| Bettor funding | [1,000 zUSDC faucet claim](https://explorer.testnet.liteforge.zeeve.net/tx/0xe79747f19024e903697bba69cd645196c802f5c0780786af72d7f564121bf105) and [3 zUSDC approval](https://explorer.testnet.liteforge.zeeve.net/tx/0x211260356833ee2967f436c7b297983649fef946681edb2ce74cf76457733c93). |
| Home win Single | [LiteForge ticket 1](https://explorer.testnet.liteforge.zeeve.net/tx/0x497d814dcddcde9aa2d7d2fe538e21c68c35a2d829a4e2d3438537d7625d4af3), 1 zUSDC. |
| Draw Single | [LiteForge ticket 2](https://explorer.testnet.liteforge.zeeve.net/tx/0x6391fe06d86a8e84cfb3ba93c8263a2a8e74432b991e4aa0a76a9bb73ac9d017), 1 zUSDC. |
| Away win Single | [LiteForge ticket 3](https://explorer.testnet.liteforge.zeeve.net/tx/0x229d57cf7806ce85058928de17912c0aa6f190ab6e284a2b97035572bdddbd42), 1 zUSDC. |
| Resolution and payout | Pending the real fixture's final score. |

## Earlier contracts

| Step | Evidence |
| --- | --- |
| Reserve funding | [LiteForge deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0x8895a047cdad8a1173ee63d9d2b211c1b398538c854bbcb706b405a69ab1f8e6) at block 78301406. The resulting free reserve was 2,000,000,000 zUSDC. |
| Home win Single | [LiteForge ticket 1](https://explorer.testnet.liteforge.zeeve.net/tx/0x6828971ca860190349213142a0d5507284621751bcd88c6ccf76eb02203de38f), 1 zUSDC stake, 1.588235 zUSDC locked return. |
| Draw Single | [LiteForge ticket 2](https://explorer.testnet.liteforge.zeeve.net/tx/0xda0d00fcaaad30738bc9101225c11e1189c9e34c1999ce4c79ae17b9438fb3ae), 1 zUSDC stake, 4.5 zUSDC locked return. |
| Away win Single | [LiteForge ticket 3](https://explorer.testnet.liteforge.zeeve.net/tx/0x12da758808f99786ca80a147d2c84d447063e1de3870528faa22d650f937da4d), 1 zUSDC stake, 4.8 zUSDC locked return. |
| GenLayer resolution and LiteForge certification | Pending the real fixture's final score. |
| Ticket settlement and claim | Pending certification. The bettor's claim calls `settle` and records `BetSettled` and the zUSDC transfer in the same receipt. |

Each outcome has a separate testnet Single so the trace can follow whichever result wins. The hosted worker logs its verification of the finalized Studio receipt before it sends the LitVM certification. It then logs the confirmed LitVM transaction linked to the same Studio hash. The test bettor uses the same LitVM `settle` call as the Receive payout button in My bets. [GenLayer finality](https://docs.genlayer.com/understand-genlayer-protocol/core-concepts/optimistic-democracy/finality)

## Staged in-play tickets

After the match started, the treasury deposited 1,000 test zUSDC in the staged sportsbook using its faucet allowance. The staged sportsbook uses the same registry and resolver as the current pre-match sportsbook. [Reserve deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0x5170daac8a533a7c05f8982ebcfc7a14127c3ec8b43891a8ccbd4eb5fefb135e)

Both ESPN views reported 0–0 at 17:00. The staged contract published 57 live offers and accepted three 1 zUSDC Singles at the published prices. A simulation of all three outcomes in one batch reverted with `DuplicateMarket`. The three separate tickets reserved 10.021487 zUSDC of possible returns and left 992.978513 zUSDC available. [Live prices](https://explorer.testnet.liteforge.zeeve.net/tx/0x60c0a8d6f076d9618d23c352b1f66b19a03f1708bbf409fb1326e494ba538ebe) · [Home win ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x16bd1f53e8bcacfe4a35be6714720526762ec33f977903bf9bd899e88c977c87) · [Draw ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x40d3408826c9707feb07b8801530520782a2c28289e252bba0f531dc08f77e93) · [Away win ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x6c03df95bfbb494723d66fef8945447543f045667fe16cb84d954ef2b724787f)

Run `node scripts/verify-testnet-trace.mjs deployments/glovaryn-in-play-trace.json` to verify the stage funding, observed clock, locked odds and placement before quote expiry. The staged tickets await the same finalized match result as the current pre-match tickets. [Staged manifest](../deployments/glovaryn-in-play-trace.json)

## Verify the evidence

Run `npm ci` with Node.js 24, then `node scripts/verify-testnet-trace.mjs deployments/glovaryn-settlement-trace.json`. Run the command without a manifest path to verify the earlier trace. The script uses the two public testnet RPCs and requires no wallet or keys. It reconstructs the opening reserve from token transfers and the absence of ticket liabilities through the funding block. It also checks transaction calldata, stake transfers, locked ticket returns, and placement before the betting cutoff.

Once the certification and claim hashes are recorded, the same script checks the successful finalized Studio transaction, the exact fixture identity and stored score, the matching hash and result in the LiteForge certification receipt, and the subsequent winning payout transfer to the original bettor. It reports the recorded LiteForge block times and checks the Studio appeal deadline when present. [Glovaryn manifest](../deployments/glovaryn-settlement-trace.json) · [Earlier manifest](../deployments/testnet-settlement-trace.json)
