# Public testnet settlement trace

GenLayer Studio Next independently fetches ESPN's match summary and league scoreboard and checks that the evidence agrees. The hosted worker verifies the finalized decision before it certifies the fixture on LitVM.

## Reserve for the unified sportsbook

The treasury transferred 1,990,000,000 zUSDC from the earlier sportsbook's free reserve to the contract used for both pre-match and in-play tickets. At LiteForge block 78520082, the receiving sportsbook held 1,990,001,000.748419 zUSDC of free reserve. The earlier contract still held 9,999,991.441766 zUSDC of free reserve and the same 11.338235 zUSDC of locked payouts. [Withdrawal](https://explorer.testnet.liteforge.zeeve.net/tx/0x2d51bd51d405cf311b1806e3fea45b91308314d431c0131cc2726fa2c7cfcd9b) · [Deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0x03e261739c366b2b889d17cc1f462e9c8098d77d43ac0505f514ff84a1c4a2fb) · [Reserve manifest](../deployments/glovaryn-unified-reserve.json)

## Active Studio resolver

The current resolver finalized Lazio vs Atalanta at 2–2. The hosted worker certified the exact Studio hash on the fixture's original LitVM registry at block 78518800. This records the current resolver's direct evidence retrieval and preserves the settlement route for earlier tickets. [Finalized Studio decision](https://explorer-studio-dev.genlayer.com/tx/0xc83f880a3a421f435936b30fef63946172cb8baefc71fc62e148196ad0a7e574) · [LiteForge certification](https://explorer.testnet.liteforge.zeeve.net/tx/0xcbc1689e562c19c2cd070b4a2f3efc5292920c01734479a2cd32ae2c35e8bf94)

## Abandoned fixture and refunds

Heerenveen vs Cambuur kicked off at 11:15 UTC on December 6, 2026. ESPN marked the match abandoned while the displayed score was 2–1. Under the published settlement rules, an abandoned fixture voids each Single and makes its full stake claimable. The worker verified the Studio result and certified the same hash on LitVM at 13:04:27 UTC. [Match feed](https://glovaryn.vercel.app/match-feed/ned.1/401875524) · [Finalized Studio resolution](https://explorer-studio-dev.genlayer.com/tx/0x605cb4060130d1031d39c48604efff1ea5d8df39198dc58d8648b34c8a155703) · [LiteForge certification](https://explorer.testnet.liteforge.zeeve.net/tx/0x5fef2e96bd999aa089b227a9fae7198f5f5f5ac42e85f00fc4a9582cfb2840ee)

ESPN later reported full time for Heerenveen vs Cambuur at 2–1 and Go Ahead Eagles vs FC Twente at 3–2. The earlier testnet certifications and refunds remain part of the recorded contract history. The worker now waits through the interruption recheck period before certifying a void. [Heerenveen match history](https://glovaryn.vercel.app/sports/1) · [Go Ahead match history](https://glovaryn.vercel.app/sports/4)

### Glovaryn pre-match contracts

| Step | Evidence |
| --- | --- |
| Reserve funding | [LiteForge deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0xc4cbc5efa0dc89eeb4a14e21b49945a1a28136c7a135862f4edcd93312711b9f). The resulting free reserve was 2,000,000,000 zUSDC. |
| Bettor funding | [1,000 zUSDC faucet claim](https://explorer.testnet.liteforge.zeeve.net/tx/0xe79747f19024e903697bba69cd645196c802f5c0780786af72d7f564121bf105) and [3 zUSDC approval](https://explorer.testnet.liteforge.zeeve.net/tx/0x211260356833ee2967f436c7b297983649fef946681edb2ce74cf76457733c93). |
| Home win Single | [LiteForge ticket 1](https://explorer.testnet.liteforge.zeeve.net/tx/0x497d814dcddcde9aa2d7d2fe538e21c68c35a2d829a4e2d3438537d7625d4af3), 1 zUSDC. |
| Draw Single | [LiteForge ticket 2](https://explorer.testnet.liteforge.zeeve.net/tx/0x6391fe06d86a8e84cfb3ba93c8263a2a8e74432b991e4aa0a76a9bb73ac9d017), 1 zUSDC. |
| Away win Single | [LiteForge ticket 3](https://explorer.testnet.liteforge.zeeve.net/tx/0x229d57cf7806ce85058928de17912c0aa6f190ab6e284a2b97035572bdddbd42), 1 zUSDC. |
| Refund claims | Each ticket returned 1 zUSDC to the bettor. [Home win ticket refund](https://explorer.testnet.liteforge.zeeve.net/tx/0xb82aed5707afe82b95f2714f0abf389ad038d8608b0a96bd792ae483ce93a822) · [Draw ticket refund](https://explorer.testnet.liteforge.zeeve.net/tx/0x8df04cde446c775cad05fd26c5e9de642d23995c1162c748cd636eeef02f50b1) · [Away win ticket refund](https://explorer.testnet.liteforge.zeeve.net/tx/0xf01a70344889cea35a4d3b97b9302ab4d92115609bfa12c380d1c74b80f44c25) |

### Earlier pre-match contracts

| Step | Evidence |
| --- | --- |
| Reserve funding | [LiteForge deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0x8895a047cdad8a1173ee63d9d2b211c1b398538c854bbcb706b405a69ab1f8e6) at block 78301406. The resulting free reserve was 2,000,000,000 zUSDC. |
| Home win Single | [LiteForge ticket 1](https://explorer.testnet.liteforge.zeeve.net/tx/0x6828971ca860190349213142a0d5507284621751bcd88c6ccf76eb02203de38f), 1 zUSDC stake, 1.588235 zUSDC locked return. |
| Draw Single | [LiteForge ticket 2](https://explorer.testnet.liteforge.zeeve.net/tx/0xda0d00fcaaad30738bc9101225c11e1189c9e34c1999ce4c79ae17b9438fb3ae), 1 zUSDC stake, 4.5 zUSDC locked return. |
| Away win Single | [LiteForge ticket 3](https://explorer.testnet.liteforge.zeeve.net/tx/0x12da758808f99786ca80a147d2c84d447063e1de3870528faa22d650f937da4d), 1 zUSDC stake, 4.8 zUSDC locked return. |
| Resolution and refund | The earlier registry's two-hour delay allowed certification from 13:15 UTC. All three tickets refunded 1 zUSDC each. [Finalized Studio resolution](https://explorer-studio-dev.genlayer.com/tx/0x4e1bd8888f3135cab71053421bfe41de321f6d688b45d8cf17d371c040ace34b) · [LiteForge certification](https://explorer.testnet.liteforge.zeeve.net/tx/0xc1dc5bfdcb14478891ec8984593338b1121b1db642d2c010ec5b60769761aa29) · [Earlier manifest](../deployments/testnet-settlement-trace.json) |

### Staged in-play tickets

After the match started, the treasury deposited 1,000 test zUSDC in the staged sportsbook using its faucet allowance. The staged sportsbook uses the same registry and resolver as the current pre-match sportsbook. [Reserve deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0x5170daac8a533a7c05f8982ebcfc7a14127c3ec8b43891a8ccbd4eb5fefb135e)

Both ESPN views reported 0–0 at 17:00. The staged contract published 57 live offers and accepted three 1 zUSDC Singles at the published prices. A simulation of all three outcomes in one batch reverted with `DuplicateMarket`. The three separate tickets reserved 10.021487 zUSDC of possible returns and left 992.978513 zUSDC available. [Live prices](https://explorer.testnet.liteforge.zeeve.net/tx/0x60c0a8d6f076d9618d23c352b1f66b19a03f1708bbf409fb1326e494ba538ebe) · [Home win ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x16bd1f53e8bcacfe4a35be6714720526762ec33f977903bf9bd899e88c977c87) · [Draw ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x40d3408826c9707feb07b8801530520782a2c28289e252bba0f531dc08f77e93) · [Away win ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x6c03df95bfbb494723d66fef8945447543f045667fe16cb84d954ef2b724787f)

The same registry certification made all three in-play stakes claimable. The bettor recovered 3 zUSDC in total. The staged sportsbook's free reserve returned to 1,000 zUSDC. [Home win ticket refund](https://explorer.testnet.liteforge.zeeve.net/tx/0x3bef81b7f364c7e9f9cbdcac7e3e236e79846755d9e8ded64f81f284d183fed7) · [Draw ticket refund](https://explorer.testnet.liteforge.zeeve.net/tx/0x227a48ea60bcf92ea9497febed0712413bf008e04b7c1ab2b80503e091392984) · [Away win ticket refund](https://explorer.testnet.liteforge.zeeve.net/tx/0xc5440dcd17b79bcc0feeef2ab0a97f59591d4d0234fef6e6eb77d208123cc764)

### Go Ahead Eagles vs FC Twente

The test bettor placed separate 1 zUSDC Singles on home, draw and away on the current, earlier and staged sportsbooks. ESPN marked the fixture abandoned with the displayed score at 1–1. The worker relayed the finalized void to both registries, and the bettor recovered all nine stakes. The in-play tickets had locked their prices at 0–0 in the second minute. [Finalized Studio resolution](https://explorer-studio-dev.genlayer.com/tx/0x644fb98f8ad7ab359e30e0813ae99aa6ee73c0b8c9c7148bb16209f38d024964) · [LiteForge certification](https://explorer.testnet.liteforge.zeeve.net/tx/0x8b3432730bddf9e81fb0dcb1866c153d1beb99064c49e47e4617143e9388a010) · [Current refunds](../deployments/glovaryn-winning-trace.json) · [Staged in-play refunds](../deployments/glovaryn-in-play-winning-trace.json) · [Earlier refunds](../deployments/glovaryn-earlier-winning-trace.json)

## Full-time result and winning claim

Everton vs Fulham finished 2–2 on December 6, 2026. GenLayer fetched and compared the match evidence, finalized the result, and the hosted worker relayed that same transaction hash to LitVM.

| Step | Evidence |
| --- | --- |
| Current reserve funding | The LiteForge deposit created 2,000,000,000 zUSDC of free reserve at block 78424504. [Reserve deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0xc4cbc5efa0dc89eeb4a14e21b49945a1a28136c7a135862f4edcd93312711b9f) |
| Pre-match winning ticket | Ticket 22 staked 1 zUSDC on the draw and locked 3.25 zUSDC. [Ticket placement](https://explorer.testnet.liteforge.zeeve.net/tx/0xa78d96b082271d5cac04b7eb60547792797bbf786c33dbd36012477c8929e50d) |
| In-play winning ticket | Ticket 8 staked 1 zUSDC on the draw and locked 2.251581 zUSDC. [In-play placement](https://explorer.testnet.liteforge.zeeve.net/tx/0x9e02291f747fb709b9a99a374d52cab8129e7bae1b56fa125dc481774b9c3424) |
| Studio Next verdict | Validators finalized the 2–2 regulation result. [GenLayer receipt](https://explorer-studio-dev.genlayer.com/tx/0x427e1f24b6baaba2b75d6cad33f54d56f8a3d613b5a695b64e62debaff2ba1d8) |
| LiteForge certification | The certification records the exact Studio transaction hash and 2–2 score. [LitVM receipt](https://explorer.testnet.liteforge.zeeve.net/tx/0x0b19255f99eb874f8561da1009b5c52d44c2d27f0ea5ce334e137eca6208e4d4) |
| Ticket settlement and claim | The bettor received 3.25 zUSDC on the current sportsbook and 2.251581 zUSDC on the staged one. Both receipts record `BetSettled` and a zUSDC transfer to the bettor. [Pre-match claim](https://explorer.testnet.liteforge.zeeve.net/tx/0xf945f1dcd9830eb1c9c61606860a18a117395b1f946f75fed3e24fe4d0c7ef32) · [In-play claim](https://explorer.testnet.liteforge.zeeve.net/tx/0x08cce46d959919d590a76e3f38e40cbb9bdc3c42124abffc45dea619fd831192) |
| Automatic release for losses | The hosted gas-only worker settled the two losing tickets in each book with zero payout. The stakes stayed in the respective sportsbook and each book's free reserve increased by the released liability, 5.6 zUSDC pre-match and 6.442439 zUSDC in play. [Pre-match release](https://explorer.testnet.liteforge.zeeve.net/tx/0xc3b5110062541f7e0a5ac16b3a95cd48998a03c4b436541651dc63fdc62b2c50) · [In-play release](https://explorer.testnet.liteforge.zeeve.net/tx/0x6cfd09ad10bc1b1156e5fec0c8456979b141e5860831bad195e92c758ace587b) |

Run `node scripts/verify-testnet-trace.mjs deployments/glovaryn-backup-payout-trace.json` for the current sportsbook or `node scripts/verify-testnet-trace.mjs deployments/glovaryn-in-play-everton-trace.json` for the staged in-play sportsbook. The two manifests use the same GenLayer decision and LiteForge certification. [Pre-match manifest](../deployments/glovaryn-backup-payout-trace.json) · [In-play manifest](../deployments/glovaryn-in-play-everton-trace.json)

The staged sportsbook offered 42 live prices for Everton vs Fulham at 1–1 in the 46th minute. It accepted three 1 zUSDC Singles and reserved their full locked returns. These tickets use the same outcome certification as the current pre-match tickets. [Live quote](https://explorer.testnet.liteforge.zeeve.net/tx/0x9efb04e0408101210d24edb365fab65f67d03eb2160fa3ef42e9d00860adc136) · [Staged Everton vs Fulham manifest](../deployments/glovaryn-in-play-everton-trace.json)

The Vercel worker logs the finalized Studio receipt before sending the LitVM certification and records the confirmed certification with the same Studio hash. The test bettor uses the same LitVM `settle` call as My bets. A successful claim emits `BetSettled` and transfers zUSDC to the original bettor in the same receipt. [GenLayer finality](https://docs.genlayer.com/understand-genlayer-protocol/core-concepts/optimistic-democracy/finality)

Athletic vs Real Madrid is a separate current-contract fixture with its own test placements. [Athletic vs Real Madrid manifest](../deployments/glovaryn-laliga-payout-trace.json)

## Verify the evidence

Run `npm ci` with Node.js 24, then `node scripts/verify-testnet-trace.mjs deployments/glovaryn-settlement-trace.json`. Use `deployments/glovaryn-in-play-trace.json` for the in-play refunds or any linked manifest to verify its receipts. The script uses the two public testnet RPCs and requires no wallet or keys. It reconstructs the opening reserve from token transfers and the absence of ticket liabilities through the funding block. It checks transaction calldata, stake transfers, locked returns, placement before cutoff and, where applicable, live quote expiry.

Once claim hashes are recorded, the verifier checks the finalized Studio transaction, exact fixture identity and stored outcome, matching hash and result in the LiteForge certification, and each refund or winning payout transfer to the original bettor. It reports the LiteForge block times and checks the Studio appeal deadline when present. When reserve-release hashes are present, it verifies a zero payout and no zUSDC transfer for every losing test ticket. [Glovaryn refund manifest](../deployments/glovaryn-settlement-trace.json) · [Staged refund manifest](../deployments/glovaryn-in-play-trace.json)
