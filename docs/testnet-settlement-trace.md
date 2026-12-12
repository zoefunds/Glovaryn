# Public testnet settlement trace

## Current production deployment

The current sportsbook opened with **2,000,000,000 zUSDC** in free reserve and zero tickets or locked payouts. The Dec 8 Barcelona vs Man City fixture provides a complete trace from the new contracts. The bettor entered **50 zUSDC total** for 13 Singles. Ticket #4 received a **3.846154 zUSDC** stake at fixed odds of **2.10** on Under 3.5 goals. GenLayer finalized **2–1**, and the bettor received **8.076923 zUSDC** for that ticket in a batch claim. The losing draw ticket paid zero and its stake stayed in the reserve. [Current genesis record](../deployments/refresh/genesis.json) · [Trace manifest](../deployments/refresh/barcelona-man-city-trace.json)

| Step | Verified testnet transaction |
| --- | --- |
| Funded the reserve before the first ticket | [LitVM reserve funding](https://explorer.testnet.liteforge.zeeve.net/tx/0x52b6b5ebdc91ff14efe2dbc47c3cb8c239d24a2e5a52d4d2bdfd2b82720a16dc) |
| Accepted and split the 50 zUSDC stake on chain | [LitVM placement](https://explorer.testnet.liteforge.zeeve.net/tx/0xd6e41329488b803b0885f4b1af964ea41e86b409089e2d858583c66d3f219b2a) |
| Finalized the regulation score from match evidence | [GenLayer Studio Next verdict](https://explorer-studio-dev.genlayer.com/tx/0x074102281dbc2693a5f94f177d62089c69f510226ce9fc4516c99312a60f675a) |
| Certified that same Studio hash after its appeal deadline | [LitVM certification](https://explorer.testnet.liteforge.zeeve.net/tx/0x8ba61466be7ab5f27eb717126fd174cf036071c0141c4cf7942659d8c0fc6093) |
| Settled the losing draw ticket and released its reserved liability | [LitVM loss settlement](https://explorer.testnet.liteforge.zeeve.net/tx/0xdd87745ac93070b4fdecaa9128552a8f1028e7d80ad1014a67287ae738c45c8a) |
| Settled the winning ticket and sent zUSDC to the bettor | [LitVM batch claim](https://explorer.testnet.liteforge.zeeve.net/tx/0x569bcfe3c66119a93c70f184cb9e245428b6740b290ebfa58aa5dc5fb1f91326) |

Run `node scripts/verify-testnet-trace.mjs deployments/refresh/barcelona-man-city-trace.json` to verify the public receipts. The command checks the original reserve and faucet, the on-chain stake split and accepted odds, the successful finalized Studio decision, the shared transaction hash, the zero-payout loss and the winning transfer.

## December 6 reserve funding

The December 6 audit used a separate fixture registry, zUSDC token and sportsbook. The treasury supplied 2,000,000,000 test zUSDC in one deposit. At the funding block, the registry contained zero fixtures and the sportsbook contained zero tickets and zero locked payouts. [Funding transaction](https://explorer.testnet.liteforge.zeeve.net/tx/0x393eb426a5a30f4a0fe8a0159a4d7d110f522dbf6804c76992b95ba59764eb25) · [Funding manifest](../deployments/glovaryn-fresh-reserve.json)

## Deployed resolver

Studio Next finalized deployment of the new Glovaryn resolver. It fetches the ESPN match summary and league scoreboard directly, checks both against the on-chain fixture and requests validator agreement. A hosted relay verifies the successful finalized receipt and sends the fixture verdict and exact Studio hash to LitVM. [Resolver deployment](https://explorer-studio-dev.genlayer.com/tx/0xfc68b61b419001d6346257f35a101947068437adc6f9e64846281172e58c1cc8)

The new resolver's test invocation used a reserved fixture ID outside the sportsbook board. It finalized a 2–2 regulation score and returned the expected decisions for a draw, a home win, and combined goals selections. [Fresh resolver test transaction](https://explorer-studio-dev.genlayer.com/tx/0xc245ad694b56f1ca3412f5469065474381639ca3362cdfa53fd27e395ca12c2c)

Run `forge build`, then `node scripts/verify-deployments.mjs` to verify the deployed bytecode, chain settings and exact Studio contract source. `node scripts/verify-testnet-trace.mjs <manifest.json>` verifies a completed fixture trace from its recorded receipts. Both commands read the public testnets without wallet keys.

## Juventus vs Udinese on December 6, 2026

The fresh sportsbook accepted three 1 zUSDC Singles before kickoff. GenLayer independently finalized Juventus's **4–0** win. The hosted relay certified that result and its exact Studio transaction hash on the LitVM registry at 18:50:14 UTC. The audit wallet later used **Claim all wins** to receive **1.47619 zUSDC** in a single transaction. The two losing tickets each paid 0 and their stakes remained in the sportsbook. [Trace manifest](../deployments/glovaryn-fresh-juventus-trace.json)

| Step | Verified testnet transaction |
| --- | --- |
| Reserve deposit and resulting free reserve of 2,000,000,000 zUSDC | [LiteForge reserve funding](https://explorer.testnet.liteforge.zeeve.net/tx/0x393eb426a5a30f4a0fe8a0159a4d7d110f522dbf6804c76992b95ba59764eb25) |
| Winning Single placed at 1.47619 | [LiteForge ticket #1](https://explorer.testnet.liteforge.zeeve.net/tx/0x2915019354ba139626e0c2b04afc700b3bbf3b13522265c4f44b962a19c5c58d) |
| Two losing Singles accepted at 3.95 and 6.50 | [LiteForge ticket #2](https://explorer.testnet.liteforge.zeeve.net/tx/0xb8b33567c440efe105cc5c7d0cfd898b0076e9ddea38ab7a2ad443fe3ac6e06d) · [LiteForge ticket #3](https://explorer.testnet.liteforge.zeeve.net/tx/0x3203cd5258ee0199644cc5bed893348499e64f4e8cacfb4677e21eb7aca1f1a4) |
| Independent final verdict of 4–0 | [GenLayer Studio Next resolution](https://explorer-studio-dev.genlayer.com/tx/0xd57370617e0a5ab849ec634f501d882ca7881ebe7ce0ab24e77f619fd98581d1) |
| Authorized relay referencing that exact Studio hash | [LiteForge fixture certification](https://explorer.testnet.liteforge.zeeve.net/tx/0xfad8602fa79c817eec8a7fba1ee2b3dd7918898bdfbe91622b9b30ba3c2c0278) |
| Settled both losses and unlocked 10.45 zUSDC of reserved liability | [LiteForge loss settlement](https://explorer.testnet.liteforge.zeeve.net/tx/0x8408c725c79c72cff3e3fbf19d1071076a645d9a1b6502f599726c6ea37d1796) |
| Settled ticket #1 and paid 1.47619 zUSDC to the bettor | [LiteForge winning claim](https://explorer.testnet.liteforge.zeeve.net/tx/0x6f06afe2629e58652137a88c015322dd60993ca3e701eef6f49caa3af646a766) |

Run `node scripts/verify-testnet-trace.mjs deployments/glovaryn-fresh-juventus-trace.json` to reproduce the receipt verification. It checks placement before kickoff, the finalized Studio receipt and fixture arguments, the matching LitVM certificate after the appeal deadline, the payout transfer and zero transfers for the losses.

## First-half evidence

The first-half resolver finalized Barrow vs Kidderminster at **1–0 at half time** and **2–2 after regulation**. It also finalized Chelsea vs Liverpool at **1–0 at half time** and **3–0 after regulation**. Both historical checks use a reserved fixture ID. The LitVM results contract checks first-half evidence against an existing regulation certification in the current fixture registry before storing the score. [Cup verdict](https://explorer-studio-dev.genlayer.com/tx/0xb2ab11beb2271c8df546d275d0dbc74b9b54dcae0ad0a297140adddf7c2e757f) · [League verdict](https://explorer-studio-dev.genlayer.com/tx/0x02c2041eccb7fdd7458df547caa487258dfeb33af0ebc4a25bf10a791d096ecc) · [LitVM deployment](https://explorer.testnet.liteforge.zeeve.net/tx/0x1361192395931a27c45136573a8d6717e70cc53ac428bb29a2109804bbd5eb50)

Reproduce the recorded Studio verification with `node scripts/verify-half-time.mjs --cup 0xb2ab11beb2271c8df546d275d0dbc74b9b54dcae0ad0a297140adddf7c2e757f`.

The first-half relay also ran on the registered Juventus fixture. GenLayer verified **1–0 at half time** and **4–0 after regulation**. The staged LitVM contract accepted that score after checking the existing 4–0 certification and recorded both Studio hashes. [Studio first-half verdict](https://explorer-studio-dev.genlayer.com/tx/0x6888eef7174b3fa30b96a39cced40918b48c017ff2e8999a89bde36ab3fc1349) · [LiteForge first-half certification](https://explorer.testnet.liteforge.zeeve.net/tx/0x7c5f6216668d0a59e5f2da380b0736fd41e6bb846ebf6d7201150e96c35b8ce1)

Run `node scripts/certify-half-time.mjs 1 0x6888eef7174b3fa30b96a39cced40918b48c017ff2e8999a89bde36ab3fc1349 0x7c5f6216668d0a59e5f2da380b0736fd41e6bb846ebf6d7201150e96c35b8ce1` to verify both receipts and the stored first-half score without a wallet key.

## Atlético vs Betis on December 6, 2026

The test sportsbook accepted three 1 zUSDC first-half result tickets against a 30 zUSDC reserve. The hosted worker submitted the fixture to GenLayer at full time. Studio Next finalized **5–6 after regulation** and **2–1 at half time**. The worker certified both results on LiteForge. The bettor claimed **2.00585 zUSDC** on the winning first-half ticket at the originally accepted price. [Atlético trace manifest](../deployments/glovaryn-atletico-period-trace.json)

| Step | Verified testnet transaction |
| --- | --- |
| Reserve deposit and resulting free reserve of 30 zUSDC | [LiteForge reserve funding](https://explorer.testnet.liteforge.zeeve.net/tx/0xd952329bebd1cd886ba54860ec2a77a91d05f8e4fe8bb334c5c18bead1443e60) |
| Three first-half Singles placed before kickoff | [Ticket #1](https://explorer.testnet.liteforge.zeeve.net/tx/0x1d9f2c911c0feac60c9b02fb916c4911738afb034283d94fc0ffc8d40465b16a) · [Ticket #2](https://explorer.testnet.liteforge.zeeve.net/tx/0xe2850ec447a24d4f806193041c474a05f4a91294db261136361f240d73c31ed7) · [Ticket #3](https://explorer.testnet.liteforge.zeeve.net/tx/0xc38276f8d89272ef1c54d4b5becf130935d65d23b147ce3160fbadbcb092e252) |
| Regulation verdict and certification at 22:05:01 UTC | [Studio verdict](https://explorer-studio-dev.genlayer.com/tx/0x025e9046be2bd7a36480f51ce51451c1055542a00ffe7a61c739e52d0b07e94a) · [LiteForge certification](https://explorer.testnet.liteforge.zeeve.net/tx/0xb970a1b8a992622b45bbcbeb3fa2568e7d7356a323b0dfd93452ead9950d2070) |
| First-half verdict and certification at 22:06:40 UTC | [Studio verdict](https://explorer-studio-dev.genlayer.com/tx/0x0b4137bdd4a4f42f6197c2964f42be1869ce224dba5f40bde6f18d2657d26a99) · [LiteForge certification](https://explorer.testnet.liteforge.zeeve.net/tx/0x52ab4e073d83ac0915eebcae42a933cb770f5800f8393ac53cde9bbbb1a0b23e) |
| Winning ticket paid 2.00585 zUSDC at 22:07:10 UTC | [LiteForge claim](https://explorer.testnet.liteforge.zeeve.net/tx/0x4e82f8ca0cbc0ffaad41ff63a6c20c2a98ce35b9ec3556f8ff1d90b1e79efe60) |
| Two losses paid 0 zUSDC, retained both 1 zUSDC stakes and released 7.970249 zUSDC of reserved liability | [LiteForge loss settlement](https://explorer.testnet.liteforge.zeeve.net/tx/0xacfc0890cfec671713cea5a61013a1ba2ce0eb791eee0e7f90d022f2d4504eeb) |

Run `node scripts/verify-testnet-trace.mjs deployments/glovaryn-atletico-period-trace.json` to check funding, placement, both finalized Studio results, the exact hashes in the LitVM certifications, the winning token transfer and the zero-payout loss settlement.

## Reserve for the unified sportsbook

On December 6, 2026, the publisher seeded the incoming sportsbook with regulation prices for 19 upcoming fixtures. After confirming each transaction, the publisher compared the stored offers against the active price source. [First price publication](https://explorer.testnet.liteforge.zeeve.net/tx/0x55c67e017d22339de4570f250b277e40642ba8288e907be6c3a55356247dee91) · [Last price publication](https://explorer.testnet.liteforge.zeeve.net/tx/0x042c00f7872c540fd2e763b445f7258d5e1feb5b31f506c708a438ad1fd8c865)

After verifying the Atlético claim, the treasury transferred **1,999,899,074.131011 zUSDC** from the earlier sportsbook's free reserve into the sportsbook that supports first-half markets. The deposit confirmed at LiteForge block **78,603,932**. Immediately afterward, the incoming book had **1,999,899,105.125161 zUSDC** free. The earlier book still held **1,523.133556 zUSDC** reserved for existing tickets and **100,000 zUSDC** of free reserve. The production price workers mirror regulation odds to the earlier book for fixtures through ID 38 so eligible earlier tickets retain Cashout. [Treasury withdrawal](https://explorer.testnet.liteforge.zeeve.net/tx/0x77a6cbb8fcf055bb1ddc0c2629cb88797a24dc9d994e63bd724e4757d418bd0a) · [Reserve deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0x7e193d6b8493c1cf9d0777ec0024317de9104c25cb150b4e4749f0cbf1f91065)

## Guadalajara vs Monterrey on December 7, 2026

The staged sportsbook published first-half and second-half result, goal total, both teams to score and double chance markets. The audit deposited 30 zUSDC and placed three 1 zUSDC second-half Singles, one for each possible result. All three placements confirmed before the on-chain betting cutoff. Run `node scripts/verify-testnet-trace.mjs deployments/glovaryn-guadalajara-second-half-trace.json` to check the funding, publication and accepted prices. Settlement uses the difference between the GenLayer-certified regulation and half-time scores. [Staged sportsbook deployment](https://explorer.testnet.liteforge.zeeve.net/tx/0xd7fb145224a36a33963fd7af296d7bcd9a04d9ea9c24fc9a810f98414886e943) · [Trace manifest](../deployments/glovaryn-guadalajara-second-half-trace.json)

The hosted worker certified both scores, **1–1 at half time** and **1–1 after regulation**, so the second-half result was a **0–0 draw**. Claim all wins paid the bettor **2.562709 zUSDC**. The other two tickets paid zero, their 1 zUSDC stakes stayed in the sportsbook, and the loss sweeper freed 6.456163 zUSDC in reserved payouts. The free reserve after settlement and the claim was **30.437291 zUSDC**.

| Step | Verified testnet transaction |
| --- | --- |
| Regulation result certified at 04:13:16 UTC | [GenLayer regulation verdict](https://explorer-studio-dev.genlayer.com/tx/0xc54cc50293619eea48776c5cd93751a3a148aa8179cc55058a9475073ffea78f) · [LiteForge regulation certification](https://explorer.testnet.liteforge.zeeve.net/tx/0xa4c735f85b983864bc84ea8fc4556d62b1aef2408754fe42e680d84eef9f9ff0) |
| Half-time result certified at 04:16:45 UTC | [GenLayer half-time verdict](https://explorer-studio-dev.genlayer.com/tx/0x39f9d7ee60d958fa9164d9a5fdfb245ebd9c22eea2309e08e5f6492fc49ec4ed) · [LiteForge half-time certification](https://explorer.testnet.liteforge.zeeve.net/tx/0x57d604a10cbf5f596a191613a56db028887b6b89a8e59f6944a7ccb8fae11ef6) |
| Winning draw ticket placed and claimed | [Ticket #2 placement](https://explorer.testnet.liteforge.zeeve.net/tx/0xe9e5229d76047b8c81b59314d050cb97f47f4ca9aad210506405f8f2a8a96acf) · [LiteForge claim](https://explorer.testnet.liteforge.zeeve.net/tx/0x31ac1161b6b76dd79341d246e9b17af84c1969fc04910a8abef4f910a3d5b52b) |
| Losing tickets #1 and #3 settled at zero | [LiteForge loss settlement](https://explorer.testnet.liteforge.zeeve.net/tx/0x6550798971da5a8870f4803a1a952a16e248d002e0dd44f005f9b979d2f04d07) |

After the audit, the treasury transferred **1,999,799,062.579141 zUSDC** in free funds to the replacement sportsbook. Its free reserve reached **1,999,799,093.016432 zUSDC** at block **78,725,352**. The first-half sportsbook retained **100,000 zUSDC** in free funds. [Treasury withdrawal](https://explorer.testnet.liteforge.zeeve.net/tx/0x900305fe706bb4c43351cf6949551a528bc5d7a0311499383e125793da3d9a89) · [Reserve deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0xc6aa872ff5badd732d93b64083c23e353246d5519f8dfdebcd18c2bf81426525)

## Venezia vs Sassuolo on December 7, 2026

The replacement football registry and its sportsbook use this fixture for the hosted cutover audit. The verified opening reserve was **30 zUSDC**. Before the 17:30 UTC kickoff, the sportsbook accepted three **1 zUSDC** second-half result tickets with accepted prices of **2.580655**, **2.510668** and **3.38659**. The free reserve after placement was **24.522087 zUSDC**. [Reserve deposit](https://explorer.testnet.liteforge.zeeve.net/tx/0xc12f7b99b87fa60025b8d20b5d8e43df5b7562a653f7f237abff30e9f0363e41) · [Home ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x1ba318e47b85639565c1872b42e81d7c9bda7306b537720ec2255b98cdd0d573) · [Draw ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0xbc6486290dd8896c5fa6095a11d99e4113554b229b19462630b66424ac37de12) · [Away ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x96ecd2bf049391f26157463851f067c9ec210d26d7002fac62407d3131cffa65)

GenLayer finalized a 2–1 regulation result and a 0–1 half-time score, so Venezia won the second half 2–0. LitVM certified both decisions using their finalized Studio transaction hashes. The hosted worker settled the two losing tickets for zero and released their reserved liability. The winning ticket paid the audit wallet **2.580655 zUSDC** through Claim all wins. Run `node scripts/verify-testnet-trace.mjs deployments/glovaryn-venezia-football-trace.json` to verify the funding, placements, verdicts, loss settlement and claim. [Regulation certification](https://explorer.testnet.liteforge.zeeve.net/tx/0x3194222177b547f8d1aef045e644f3cca9ee51dc443182689c7ba9525f2cad9b) · [Half-time certification](https://explorer.testnet.liteforge.zeeve.net/tx/0xd50456c1a9954d41745b3dd58cb3d5a1287189a7e455a8f9da21c307e98ba649) · [Loss settlement](https://explorer.testnet.liteforge.zeeve.net/tx/0xb7f2abdcaefef4775d62f81af7a098ddfb520b219455114dcd6e2d3eaf6c18ae) · [Winning claim](https://explorer.testnet.liteforge.zeeve.net/tx/0x60e7c26ca81649c5325894283b14c3c9218127a4aa9a2b0d3e11f0263f9befef) · [Trace manifest](../deployments/glovaryn-venezia-football-trace.json)

## Staged Banker System audit

The staged sportsbook received a 1,000 zUSDC reserve deposit and accepted six 2-of-3 System tickets before kickoff on December 12. Each ticket staked 1.000001 zUSDC total, with Melbourne Victory vs Newcastle Jets as the Banker and goal-total selections from Eintracht Braunschweig vs Karlsruher and Erzurum vs Kasimpasa. LitVM recorded the Banker and the fixed odds in each ticket. The six placements reserved 34.423806 zUSDC and left 971.5762 zUSDC free. [Reserve funding](https://explorer.testnet.liteforge.zeeve.net/tx/0x6b37733770ea2dad938ae15dc1d297c62c869d26bca688708285958d88921797) · [First Banker ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0xf1f56981ae107961573c75447a160e1be5c20e0ffd85a5cf8cebd698e4a3cd9e) · [Full manifest](../deployments/banker-system-trace.json)

Run `node scripts/verify-banker-trace.mjs` to verify the reserve, published odds and accepted tickets. The audit is awaiting certified results and the associated settlement receipts.

## Staged Flexi audit

The isolated Flexi sportsbook received **100 zUSDC** from the test audit wallet and accepted two **1 zUSDC** tickets on the same three December 12 fixtures as the Banker audit. Each ticket needs two correct selections. One uses three Over 2.5 selections and locks **1.493910 zUSDC**. The other uses three Under 2.5 selections and locks **2.308120 zUSDC**. LitVM reserved **3.802030 zUSDC** and left **98.197970 zUSDC** free after placement. [Reserve funding](https://explorer.testnet.liteforge.zeeve.net/tx/0x49364a87895198ed786735faf89d057bf5c93fa23a2814a9dbf483de0377e568) · [Over ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0x895c03e0bc1c328f99b3ddf61eae566b3ca73e992130603439f660abae830950) · [Under ticket](https://explorer.testnet.liteforge.zeeve.net/tx/0xfaf958b7f9ef7ca06b3dd1c0bc26a5ce060fa4e0d2b6ae59950f71f915452bdb) · [Trace manifest](../deployments/flexi-trace.json)

Run `forge build` and `node scripts/verify-flexi-trace.mjs` to replay the audit from public receipts. The certified results and associated settlement receipts are pending.

## Auto Cashout audit

An isolated LiteForge deployment accepted a 10 zUSDC test ticket and an Auto Cashout threshold of 12 zUSDC. With a controlled starting quote of 9.7 zUSDC, the rule remained armed. A second controlled price publication brought the quote to 12.125 zUSDC. The hosted Vercel worker executed the rule on LiteForge and the contract transferred exactly 12.125 zUSDC to the bettor. The audit book then received normal fixture prices. [Rule transaction](https://explorer.testnet.liteforge.zeeve.net/tx/0x9d3f016261cceb07d1197e55f7a97932d0dd0169f0655c28d01513ec74c50cff) · [Hosted payout](https://explorer.testnet.liteforge.zeeve.net/tx/0x847ee44bc33ac1a820e0d377abc29fbb58d2c02deb8c9c2988d8f2805ad33495) · [Trace manifest](../deployments/glovaryn-auto-cashout-trace.json)

Run `node scripts/verify-auto-cashout-trace.mjs deployments/glovaryn-auto-cashout-trace.json` to check funding, placement, the threshold, both price publications and the token transfer from public receipts.
