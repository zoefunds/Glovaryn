# Sportsbook architecture

The product follows the fixture discovery, staking, evidence review, wallet state, and redemption workflow from the functional reference examined at commit `5021e25216866b8115639664561fa49836c469c3`. Its contract, tests, source adapters, frontend routes and keeper helped identify useful boundaries. Glovaryn uses separate LitVM custody and Studio Next adjudication, a static football-first frontend, and a scheduled fixture importer.

## Market lifecycle

1. The limited registrar imports real fixture IDs, official published kickoff, league, and stable home and away team IDs. Identity is immutable and a league/event pair is unique. Fixture names are presentation labels.
2. The registrar publishes fixed odds for supported selections. LitVM returns one joint price for an eligible Multiple with up to eight selections from different markets in the same fixture.
3. Bets close five minutes before kickoff. The token approval and stake are separate wallet-confirmed LitVM transactions. The sportsbook reserves the full quoted return before accepting a ticket.
4. Starting 90 minutes after kickoff, a hosted job checks for full time or an eligible void. It checks every 30 seconds from 100 through 125 minutes after kickoff. The hosted job uses the ESPN feed to schedule transactions with the registered fixture identity. Studio Next independently fetches the ESPN match summary and league scoreboard, verifies their agreement and checks adjoining dates when the UTC date omits the match. For a void, `observe_void` stores GenLayer's first matching interruption report at least 24 hours after kickoff. A separate `resolve` transaction fetches the evidence again and requires the same interruption at least 15 minutes later. A completed match can finalize during the waiting period. The worker relays only the finalized verdict. A provider change, rate limit, disagreement, in-progress status or malformed result leaves adjudication retryable.
5. Validators agree byte-for-byte on a normalized score or void. Deterministic storage binds that evidence to the complete fixture identity. The same contract exposes deterministic evaluation of individual or combined legs. No LLM decides a score.
6. A hosted relay checks the successful finalized Studio receipt, validates the target and calldata, reads finalized state, and certifies the fixture on LitVM. SportsHub authorizes the dedicated signer and checks the rules hash, certification window and replay state. The registry opens at kickoff plus 90 minutes. The worker and frontend read the certification window from the deployed registry. The relay is trusted. Preview resets or downtime can prevent certification. The registrar has a distinct key and no certification rights.
7. The sportsbook evaluates accepted tickets using the certified score. A Multiple pays only if every non-void fixture group wins. A certified void or a fixture that remains unresolved after seven days uses a multiplier of 1.00. The amount and claim action appear in My bets when the ticket's outcome is available.

Every stake enters the sportsbook balance at placement. The contract reserves the ticket's potential return from that balance. When a certified result makes a ticket a loss, the hosted worker calls the permissionless `LossSettlement` contract. It checks each ticket's status on LitVM and releases only losing liabilities. There is no zUSDC transfer on a loss, so the stake stays in the sportsbook and the released funds can back new games. Winners' payouts and voided stakes remain reserved for users to claim.

For a 100 zUSDC home-win Single at 2.00 odds, the sportsbook receives 100 zUSDC and locks a 200 zUSDC potential payout. If the away team wins, My bets shows `Lost` and a `0 zUSDC` payout. Settlement releases the 200 zUSDC hold and leaves the sportsbook with 100 zUSDC more free reserve than it had before the bet. Other tickets retain their own holds and claim rights.

The worker groups certifications into one reserve sweep per sportsbook per minute, scans eight tickets per queue job and retries safely if interrupted. A daily recovery sweep covers all tracked sportsbooks. The operator wallet pays only testnet gas and has no custody or withdrawal role. [Loss settlement deployment](../deployments/loss-settlement.json)

Each Vercel deployment publishes its own worker ID in the production build. Before a queued job calls a feed, LitVM or Studio Next, it checks the ID served by the canonical Glovaryn URL. A replaced worker sends jobs for the same release to the current deployment. A fresh registry uses new queue topics and its own archive prefix. Match URLs, the saved slip, pending transaction state and booking codes are tied to the current contracts. The receiving queue deduplicates the fixture or time slot, and a pending settlement handoff carries its GenLayer transaction hash. The daily recovery job also seeds pending work. Keep Vercel system environment variables enabled so the same worker ID is available at build time and runtime.

## Match highlights

Match pages get compact play events through the cached match feed. A reported pair of ball positions is drawn as a replay. Player markers depict schematic movement. The commentary rail lets users revisit individual plays and remains available on completed fixture pages.

After certification, a Vercel queue saves one compressed highlight snapshot per fixture in the project's private Blob store, with no expiry. A daily recovery pass queues recent completed matches that are missing an archive. Completed fixture pages request the saved snapshot first and use the provider's feed while an archive is pending. The server uses `BLOB_READ_WRITE_TOKEN` from the project's linked store.

Glovaryn's recovery job recreates pending settlement and price jobs from the active fixture registry. Settlement receipts and tickets refer to the contracts and fixture identifiers recorded when created.

## Competition coverage

The catalog keeps the original ten competition IDs and appends new IDs. The fixture importer takes the lower of the deployed registry and resolver competition counts. A separate daily cron handles each group, and each group reads at most four scoreboard requests concurrently. `node scripts/import-fixtures.mjs --dry-run c` previews the planned group without registering fixtures. The current registry and resolver support all 40 competitions in the catalog.

Cup odds require an available three-way result price. For extra time and penalty shootouts, the expanded resolver checks that both feed views agree on the official final and shootout totals. It also reconciles the summary's period scores with the official totals and uses the first two periods for settlement. Missing or inconsistent period data leaves the result pending.

## Hosting and data

Vite outputs a static site. The browser reads contracts directly over HTTP RPC and writes through an injected wallet. The Vercel fixture importer schedules private, delayed settlement jobs without a database. Retries carry the Studio transaction hash and recover submissions by matching the resolver address and calldata. The production environment holds the restricted testnet registrar, Studio operator, and LitVM certification keys as sensitive variables.

The match board, tracker, fixture details, and ticket history use the same crest renderer. It uses the ESPN team ID to look up a verified local asset or the ESPN crest. Local crests cover gaps found while checking the December 6–7, 2026 fixture feeds. File names in `src/assets/crests` are ESPN team IDs.

| Team | Crest source |
| --- | --- |
| Colombe Sportive | [Global Sports Archive](https://globalsportsarchive.com/en/soccer/team/colombe-sportive-du-dja-et-lobo/190/overview), corroborated by [Simba SC's official match listing](https://simbasc.co.tz/) |
| Simba SC | [Simba Sports Club](https://simbasc.co.tz/) |
| Salisbury | [Salisbury FC](https://www.salisburyfc.co.uk/) |
| Plymouth Parkway | [Plymouth Parkway FC](https://www.ppfc.co.uk/) |
| Horoya | [Horoya Athletic Club](https://horoyaac.com/) |
| Pyramids | [Pyramids FC](https://pyramidsfc.com/) |
| Wiliete | [Liga Unitel Girabola](https://www.ligaunitelgirabola.com/teams/wiliete) |
| Petro de Luanda | [Petro Atlético](https://petroatletico.co.ao/quem-somos/historia) |
| Nouadhibou | [Mauritanian Football Federation](https://www.ffrim.org/equipes/fc-nouadhibou) |

## References

- [Functional reference repository](https://github.com/Afghanistan8/hive)
- [LitVM LiteForge network](https://docs.litvm.com/get-started-on-testnet/network-configuration)
- [GenLayer Studio preview](https://docs.genlayer.com/developers/intelligent-contracts/tools/genlayer-studio)
- [GenLayer non-determinism](https://docs.genlayer.com/developers/intelligent-contracts/features/non-determinism)
- [GenLayer development skills](https://skills.genlayer.com/)
- [Observed public football feed schema](https://github.com/withqwerty/football-docs/blob/main/docs/espn/scoreboard.md)
- [Vercel cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)

## Network request budgets

The browser and LitVM operator share the same request policy. LiteForge requests are paced and allow up to six in flight. Odds history uses the current Zeeve limit of 3,000 blocks per read. Identical simultaneous reads share one request. Studio final-state reads run one at a time with at least 2.2 seconds between starts. The operator uses the same pacing for its Studio SDK calls.

Temporary rate limits, timeouts and server outages receive bounded retries with backoff. The queue honors reasonable `Retry-After` delays and expires old work. Contract reverts and invalid RPC parameters return immediately. Submission calls run once to avoid accidentally repeating a bet after an ambiguous response. Browser polling slows after failures and stops while the tab is hidden. Successful reads are compared with the canonical live networks in addition to the simulated failure tests.

If a certification reply is lost, the LitVM relay checks the receipt using the exact hash computed from the signed transaction. After a Studio timeout, the worker searches for the same resolver method and registered fixture arguments. It prefers a successful finalized resolution when the history also contains pending attempts. [Settlement recovery](../scripts/settlement-core.mjs)

## Fixed-odds sportsbook

The Sportsbook uses a persistent slip for Singles, Multiples and Systems. Singles can share one total stake across tickets. A Multiple pays only when every fixture group wins, with void fixture groups contributing a multiplier of 1.00. A System splits the total stake across combinations of a selected size and totals the winning or refunded combinations. LitVM allocates indivisible micro-zUSDC to the first combinations in fixture order.

The staged Banker System includes each marked selection in every combination. If a Banker loses, the contract grades the whole ticket as lost and can release its reserved liability immediately. A void Banker contributes odds of 1.00. The stake is divided over the eligible combinations, with rounding remainders going to the first combinations in unmarked fixture order. Each leg's multiplier rounds to micro-zUSDC, with Bankers applied in fixture order before the other legs. Draft and placed-ticket booking codes preserve the recorded marks. [Staged deployment](../deployments/banker-sportsbook.json) · [System payout contract](../contracts/SystemPayout.sol)

The staged Flexi sportsbook locks one payout for at least the chosen number of correct independent selections. It derives implied win chances from accepted decimal prices, computes the chance of reaching the threshold, and rounds the resulting stake return down to micro-zUSDC. Reaching the threshold makes the full return claimable. A ticket loses as soon as the remaining selections, including voids, cannot satisfy the threshold. If voids are needed to reach it, the contract removes those legs, lowers the threshold by the number of voids and recalculates using the remaining accepted prices. The contract caps that recalculation at the locked return. Eligible manual Cashout uses current odds. The fixture registry and existing GenLayer verdicts serve both staged books. [Flexi payout contract](../contracts/FlexiPayout.sol) · [Staged sportsbook](../contracts/FlexiSportsbook.sol)

Sportsbook reads the fixture registry and its GenLayer-certified regulation results. A testnet reserve backs accepted tickets even if only one wallet bets. The contract checks exact user-approved prices before pulling a stake, then locks the maximum payout. Price updates affect future bets. For same-match Multiples, the importer infers expected team goals from the listed results and goal total. The contract evaluates supported selections on a truncated goal-score distribution and quotes one price for the joint result. Selections without a shared winning score receive no quote. The publisher can change future prices and cannot adjudicate a match.

Glovaryn Test USD issued 2 billion zUSDC directly to the testnet treasury. The treasury deposited all 2 billion zUSDC into the unified sportsbook before the first fixture was registered. Wallets start with a zero balance and can use the faucet as soon as they connect. [Reserve funding](../deployments/glovaryn-fresh-reserve.json)

LitVM reserves the full return at the accepted odds. A ticket whose potential payout exceeds the free reserve plus its stake reverts before taking funds. Cashout for eligible pre-match Singles and cross-fixture Multiples uses the current posted odds. A partial cashout releases only the sold share of the liability. An edit retires the original share and books the replacement in a single transaction using the cashout credit and any additional approved stake.

## Pre-match and in-play sportsbook

`LiveSportsbook` keeps the fixed-odds ticket and reserve accounting. At kickoff, an authorized publisher can open trading with a recent match observation containing the score, elapsed time, available odds and expected remaining goals. The contract rejects odds for results already decided by the observed score. Same-match odds use the observed score plus the modeled remaining goals. The observation expires after 45 seconds or when its clock reaches 90 minutes. The publisher can also suspend trading between observations. Expiry and suspension disable both placement and eligible Cashout.

Each successive quote must advance the published match clock. A later observation timestamp cannot extend a quote at the same elapsed time, including after suspension, expiry or a score change. The provider supplies the actual clock and score. The contract enforces publisher authorization, timestamp freshness, elapsed time progression and the betting cutoff. [Deployed sportsbook](../deployments/sportsbook-in-play.json)

The Vercel worker groups overlapping fixtures into 30-second monitoring slots. It corroborates the clock, phase, score and team IDs between the match summary and league scoreboard. It shares each scoreboard response by league and date and batches LitVM reads. The next slot is queued before evidence retrieval and publication so a slow fixture cannot stop later checks. A repeated clock cannot renew a quote. If the sources disagree or a goal changes the score, trading is suspended until a subsequent observation supports a fresh quote. The worker models the remaining goals from the pre-match goal estimates and the remaining regulation time. A publication retries once after LiteForge explicitly rejects a low nonce, refreshing the publisher's pending nonce and simulating again.

Set `IN_PLAY_AUDIT=1` to log corroborated observations and modeled offers without submitting transactions. Publication uses `IN_PLAY_SPORTSBOOK` and a separate `IN_PLAY_PRICE_KEY` once audit mode is off. The pre-match worker copies the published offers and goal model into the same contract while each fixture is still open for pre-match betting. Initial price jobs seed upcoming fixtures, and later price jobs skip identical snapshots. GenLayer verifies final scores independently of the in-play publisher.

Pre-match and in-play jobs that use the sportsbook publisher run through one Vercel Queue consumer with one active job at a time. Delayed in-play jobs from earlier deployments are forwarded to this consumer. Pre-match checks due at the same time are spread over up to 90 seconds, with fixtures closer to kickoff scheduled first. In-play odds still expire on chain if a fresh observation is delayed. [Price consumer](../api/refresh-prices.mjs) · [Queue configuration](../vercel.json)

Verify both price phases on the staged contract and fund its reserve before setting `VITE_IN_PLAY_SPORTSBOOK`. That config routes new pre-match and in-play selections to one slip and one contract. Pre-match picks already in a saved slip or booking load against the current contract's odds. In-play picks must have a fresh quote.

Run `forge build` and `node --env-file=.env scripts/deploy-in-play.mjs` to stage the in-play contract using the active registry, currency and treasury. Set `DEPLOY_KEY` and `IN_PLAY_PRICE_KEY` in the operator environment. The script records the verified deployment in `deployments/sportsbook-in-play.json`. To check a submission after a timeout, pass its transaction hash to the same command. The staged contract starts with zero zUSDC and no published live odds.

To stage an expanded stack, set `SPORTS_DEPLOYMENT_RECORD` and `STUDIO_DEPLOYMENT_RECORD` to new output paths when deploying the registry and resolver. Then point `SPORTS_DEPLOYMENT_RECORD` at the staged registry record and set `IN_PLAY_DEPLOYMENT_RECORD` to a new output path before deploying the sportsbook. The staged sportsbook uses the same test token and treasury.

For matches decided in extra time or a shootout, the resolver verifies the summary's period data against the full event score and grades the first two periods. If the scoreboard provides periods for either club, both feeds must agree on that club's individual period counts. Incomplete or conflicting breakdowns keep adjudication pending. When the scoreboard omits periods, it still corroborates the event, competitors, official score, final phase and any shootout scores. [Glovaryn resolver](../deployments/football-studio.json)

## First-half settlement

The Studio half-time resolver requires a completed match and validates both regulation periods. It checks the summary's period scores against the individual goals in the match timeline. The timeline must identify the half-time and regulation boundaries. The league scoreboard must corroborate the complete match and any period scores it provides. Missing or conflicting evidence leaves the half-time score unresolved. This limits availability to fixtures with sufficiently detailed coverage. [Studio deployment](../deployments/football-half-time-studio.json)

The LitVM results contract accepts one half-time score per fixture. The contract requires the registry's authorized settlement signer, a completed regulation score, matching fixture rules and regulation goals, a unique Studio transaction hash and a certification before the seven-day cutoff. `node scripts/verify-half-time.mjs --fixture <ID> <Studio hash>` independently verifies a finalized Studio result for a registered fixture. `node scripts/certify-half-time.mjs <ID> <Studio hash> <LitVM hash>` verifies the relay and stored score. [LitVM deployment](../deployments/half-time-results.json)

The sportsbook accepts first-half result and goal-total prices before kickoff. First-half selections use the same Singles, Multiples and Systems ticket accounting. Same-match Multiples use a correlated quote. The pricing contract allocates 45% of each modeled goal rate to the first half and derives the regulation score from the sum of both halves. An impossible combination receives no quote. A first-half selection with missing evidence remains pending until its seven-day refund deadline. A same-match group that requires that evidence then voids as a group. [Sportsbook deployment](../deployments/sportsbook-period.json) · [Pricing contract](../deployments/period-prices.json)

The price worker requires full play-by-play. It can use scheduled coverage before commentary starts in competitions with observed regulation timelines. In other competitions it also requires the fixture to have commentary available. The worker schedules adjudication before publishing any first-half odds. The hosted job waits for the regulation certification, asks Studio Next to verify both halves against the completed evidence and relays the matching first-half verdict to LitVM. First-half markets appear in the match page only when their prices have been published. [Competition catalog](../shared/leagues.json) · [Price worker](../scripts/fixture-pricing.mjs) · [Settlement worker](../scripts/automatic-settlement.mjs)

For recovery or a staged test, the cron-authenticated `/api/import-fixtures?group=first-half-settlement&fixture=<ID>` route queues the same adjudication job for a registered fixture within its settlement window. The queue deduplicates the job by fixture and registry. [Recovery route](../api/import-fixtures.mjs)

Run `node scripts/check-period-cutover.mjs` to compare both sportsbooks at one LiteForge block. It reports free and reserved zUSDC in both books, compares regulation odds for upcoming matches among the newest 144 registrations and lists price gaps separately from fixtures with no source odds. Verify the completed Atlético vs Betis trace using `node scripts/verify-testnet-trace.mjs deployments/glovaryn-atletico-period-trace.json`. [Readiness check](../scripts/check-period-cutover.mjs) · [Settlement evidence](testnet-settlement-trace.md#atlético-vs-betis-on-december-6-2026)

For the production switch, set `IN_PLAY_SPORTSBOOK` and `VITE_IN_PLAY_SPORTSBOOK` to the first-half sportsbook. Set `VITE_EARLIER_SPORTSBOOK` to the outgoing unified book so its tickets remain accessible through My bets and Claim all wins. The treasury can withdraw the outgoing book's free reserve and deposit it in the incoming book. Both books enforce their reserved liabilities on LitVM. [Incoming deployment](../deployments/sportsbook-period.json) · [Outgoing deployment](../deployments/sportsbook-in-play.json)

Set `EARLIER_CASHOUT_LAST_FIXTURE` to the fixture count at cutover. The existing price workers continue publishing regulation odds to the outgoing book for those fixtures, so eligible earlier tickets can receive Cashout quotes before kickoff and during play. Both books share the same live feed observation. The outgoing publications end as those fixtures close. [Prematch worker](../scripts/fixture-pricing.mjs) · [In-play worker](../scripts/in-play-publisher.mjs)

Run `forge test --match-test testCutoverMovesFreeReserveAndBothBooksPayTheSameWallet` to rehearse the transfer with the 2 billion zUSDC genesis reserve. The test covers a rejected withdrawal into reserved funds, a loss on the outgoing book and one wallet claiming wins from both books in a single transaction. [Reserve cutover test](../test/PeriodSportsbook.t.sol)

Production tickets continue to use their original sportsbook addresses. The deployment verifier checks their exact creation and runtime bytecode hashes and constructor settings. The `verifiedBuild.sourceRevision` in each historical manifest identifies the source for the original compiler build. [Deployment verification](../scripts/verify-deployments.mjs)

## Markets for both halves

The staged sportsbook supports pre-match result, goals, both teams to score and double chance for each half. The contract subtracts the certified first-half goals from the certified regulation result, so first-half goals and any extra-time goals do not count in the second-half outcome. Same-match Multiples evaluate the two half scores and their sum together. The contract uses 45% of each modeled goal rate in the first half and the remaining rate in the second. Both halves use the same refund deadline when the certified period score is missing. [Deployed sportsbook](../deployments/sportsbook-both-halves.json) · [Pricing contract](../deployments/both-halves-prices.json)

The Guadalajara vs Monterrey trace is the settlement audit for this sportsbook. Publish and verify the completed trace before routing new production bets to the staged book. Keep `EARLIER_CASHOUT_LAST_FIXTURE` for the original live sportsbook, and set `PERIOD_CASHOUT_LAST_FIXTURE` to the fixture count when moving bets off the first-half sportsbook. Both earlier books remain available in My bets and Claim all wins. [Testnet settlement trace](testnet-settlement-trace.md#guadalajara-vs-monterrey-on-december-7-2026)

My bets gives each sportsbook its own history link. Claim all wins scans all available sportsbooks and submits one claim. Edit Bet on an eligible earlier ticket uses that ticket's sportsbook for the current Cashout quote, odds, zUSDC approval and replacement ticket. Earlier books have prices only for the fixtures they continue to cover through their cutover limits. [Browser cutover test](../test/browser/sports.spec.mjs)

The cron-authenticated `/api/import-fixtures?group=stage-period-prices` request puts upcoming prices in the same single-consumer queue as the live sportsbook. Add `&fixture=<ID>` to retry a specific fixture. Staged prices use the active book's regulation odds and period coverage. Run `node scripts/check-period-cutover.mjs --both-halves` to compare the books on one LiteForge block. The 64-offer limit gives priority to result and total lines. The check lists exact-score offers displaced by additional half markets separately from missing or changed prices in the other markets. [Cutover check](../scripts/check-period-cutover.mjs)

## Football-only fixture registry

`FootballRegistry` handles fixture identity and score certification. The registry holds no stake balances and has no pool market creation or betting methods. The sportsbook holds zUSDC. The registry keeps the fixture return fields and certification event expected by the sportsbook and half-time contracts. Every rules hash binds the registry address, so a verdict for an identically numbered fixture in another registry cannot be relayed here. [Registry contract](../contracts/FootballRegistry.sol) · [Contract tests](../test/FootballRegistry.t.sol)

The replacement LiteForge stack is staged. Set `SPORTS_DEPLOYMENT_RECORD` to a separate path to deploy a registry for staging. The deployment verifier compares constructor arguments and executable bytecode for its registry, pre-match pricing sportsbook, half-time results and two-half sportsbook. The Studio resolvers include the fixture registry in the adjudication identity and can adjudicate fixtures in either registry. [Registry deployment](../deployments/football-registry.json) · [Pricing deployment](../deployments/football-pricing.json) · [Half-time deployment](../deployments/football-half-time-results.json) · [Sportsbook deployment](../deployments/football-sportsbook.json)

Set `SPORTS_DEPLOYMENT_RECORD=deployments/football-registry.json` and `SPORTSBOOK_DEPLOYMENT_RECORD=deployments/football-pricing.json` to run the importer against the replacement stack. The importer checks that the deployed pricing sportsbook uses the selected registry before writes. Add `--event=<provider event ID>` to import one fixture. [Importer](../scripts/import-fixtures.mjs)

The Vercel settlement queue routes jobs by the registered contract address and fixture ID. The daily recovery checks both registries. An authenticated request to `/api/import-fixtures?group=stage-football-settlement&fixture=<ID>` immediately schedules the replacement registry's regulation check and, when half markets were published, its period check. Results, loss releases and archived commentary use the registry in the job. Before routing public bets to the replacement, verify its hosted settlement and payout reserve. [Queue routing](../scripts/settlement-queue.mjs)

When the replacement sportsbook is selected, My bets includes four earlier sportsbooks. Claim all wins can pay eligible tickets from all five in one LitVM transaction. A booking code copied from an earlier ticket uses current prices only after the league, provider event ID, teams and kickoff match a fixture in the new registry. An overlapping numeric fixture ID has no effect on this match. [Browser cutover test](../test/browser/sports.spec.mjs)

Venezia vs Sassuolo was imported as fixture 1 using ESPN event `401875011`. The staged sportsbook published 64 offers, including 14 for each half. [Fixture registration](https://explorer.testnet.liteforge.zeeve.net/tx/0xdf60c1e973303f91797c4976c2e2ae630db35444bd5d05e38f6417503a4f0bdf) · [Initial prices](https://explorer.testnet.liteforge.zeeve.net/tx/0x239018ad9d80d68516e0d6586a292d7ef0356305dfb2e57173f280852db2f2d0) · [Both-half prices](https://explorer.testnet.liteforge.zeeve.net/tx/0x94aed8e4979c6a01d9ffe1e9d4a8dad1f92cf013a12c9c21deced8734a95697d)
