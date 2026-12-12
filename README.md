# Glovaryn

Glovaryn is a testnet football sportsbook for pre-match and in-play fixed-odds Singles, Multiples and System tickets. Users stake and redeem zUSDC on LitVM LiteForge. GenLayer Studio Next adjudicates regulation scores. All balances and payouts are testnet tokens.

[Open Glovaryn](https://glovaryn.vercel.app/)

## Deployed contracts

| Contract | Network | Address |
| --- | --- | --- |
| zUSDC and faucet | LitVM LiteForge, 4441 | [0xdb491ddd9e5cc37d54a03e07902e849fb489002e](https://explorer.testnet.liteforge.zeeve.net/address/0xdb491ddd9e5cc37d54a03e07902e849fb489002e) |
| Football fixture registry | LitVM LiteForge, 4441 | [0x590083c42563a04e6bc2c1cb05ddaf19878b38de](https://explorer.testnet.liteforge.zeeve.net/address/0x590083c42563a04e6bc2c1cb05ddaf19878b38de) |
| Pre-match price book | LitVM LiteForge, 4441 | [0x2a79773313add3f24541d8842e49491a90f234d9](https://explorer.testnet.liteforge.zeeve.net/address/0x2a79773313add3f24541d8842e49491a90f234d9) |
| Pre-match and in-play sportsbook | LitVM LiteForge, 4441 | [0x5ccc7a98ca527f3825d9e920a0617709a03752c8](https://explorer.testnet.liteforge.zeeve.net/address/0x5ccc7a98ca527f3825d9e920a0617709a03752c8) |
| Half-time results | LitVM LiteForge, 4441 | [0x4062795b861f926fe5eff4d7a191f519f2740b83](https://explorer.testnet.liteforge.zeeve.net/address/0x4062795b861f926fe5eff4d7a191f519f2740b83) |
| LossSettlement | LitVM LiteForge, 4441 | [0x13a2f6122200285fac5b0949b62e8f0e5b00e985](https://explorer.testnet.liteforge.zeeve.net/address/0x13a2f6122200285fac5b0949b62e8f0e5b00e985) |
| MultiBookWinClaims | LitVM LiteForge, 4441 | [0x540ae7807767af56196ca90d52b40740ae31477d](https://explorer.testnet.liteforge.zeeve.net/address/0x540ae7807767af56196ca90d52b40740ae31477d) |
| Regulation resolver | GenLayer Studio Next preview, 61997 | [0x319AC4C8bF2ee4eCcc1A2A2E18F9BB24a7b7294E](https://explorer-studio-dev.genlayer.com/address/0x319AC4C8bF2ee4eCcc1A2A2E18F9BB24a7b7294E) |
| Half-time resolver | GenLayer Studio Next preview, 61997 | [0x764BCF72ECDD1C81929A292B2a72Ee1B0499b486](https://explorer-studio-dev.genlayer.com/address/0x764BCF72ECDD1C81929A292B2a72Ee1B0499b486) |

The fresh deployment receipts are recorded in [deployments/refresh](deployments/refresh/). The treasury funded a 2 billion test zUSDC reserve before fixture imports began. My bets shows tickets from the fresh sportsbook. [Genesis check](deployments/refresh/genesis.json)

## Run locally

Install Node.js 24 LTS, npm, Foundry and Python 3. Run:

```sh
npm ci
npm run dev
npm run build
npm test
```

The frontend defaults to the deployed addresses. Copy `.env.example` to `.env.local` for public endpoint or contract overrides. Change the deployment block to match a custom SportsHub deployment. Use an injected wallet on LiteForge and claim 1,000 zUSDC in the faucet every 72 hours. Obtain zkLTC for gas from the [network faucet](https://faucet.testnet.liteforge.zeeve.net/).

## Market coverage

The public registry supports 40 competitions, including the UEFA and CAF Champions Leagues, the FA Cup, the FIFA World Cup, and the Nigeria Premier Football League. Automatic imports depend on the free fixture feed. Fixtures with unavailable qualifying odds remain unpriced. See [the competition catalog](shared/leagues.json).

Tap a price to add a selection. Singles default to one total stake split over all tickets, with an optional per-selection stake. Multiples take up to 50 picks. A compatible group of up to eight picks from one fixture uses one jointly calculated price and can be combined with other fixtures. System tickets split one total stake over every combination of the selected size, using up to 15 distinct fixtures. Bets close five minutes before kickoff.

A staged sportsbook supports Bankers in System bets. A Banker is included in every combination, and a loss on it loses the whole ticket. The installed contract and public slip enable Bankers together when the current deployment manifest declares support. [Staged Banker sportsbook](deployments/banker-sportsbook.json)

The staged Flexi sportsbook accepts one stake on 3 to 15 different matches. Choose how many selections must win to earn the fixed return. LitVM locks that return, applies void rules, and calculates eligible Cashout offers. The public bet slip gates Flexi on the active contract manifest. [Staged Flexi sportsbook](deployments/flexi-sportsbook.json) · [Testnet audit](docs/testnet-settlement-trace.md#staged-flexi-audit)

Book bet copies a link that shares a draft's selections and ticket type. Opening the booking loads currently available odds from LitVM. The recipient supplies a stake and confirms placement in their wallet. The fixture registry address identifies each booking and saved slip so a fresh deployment starts with a clean slate.

Placed tickets also have a **Copy booking code** action in My bets. A ticket code opens the selections recorded on LitVM with current odds and availability. **Claim all wins** scans the wallet's tickets in the current sportsbook and claims eligible wins in one wallet transaction. Voided tickets keep their own refund action.

Public pre-match odds supply the listed results and goal totals where available. Glovaryn models alternate totals, both teams to score, double chance, team goals and exact scores. LitVM uses the posted model to price same-match picks jointly. The sportsbook starts with a 2 billion testnet zUSDC reserve and locks each accepted potential return. A ticket can stake up to 100 zUSDC. Its potential payout must be fully covered before the contract takes the stake. A void match has a multiplier of 1.00 in a Multiple or System combination. The match tracker shows reported score, clock, incidents and available event coordinates.

First-half and second-half prices open before kickoff when the match feed has full play-by-play coverage. GenLayer independently verifies the first-half score after full time. The relay certifies it on LitVM, and the sportsbook subtracts it from the certified regulation score to settle second-half tickets. [Second-half testnet trace](docs/testnet-settlement-trace.md#guadalajara-vs-monterrey-on-december-7-2026)

The Cashout tab in My bets lists tickets with a current contract quote. Eligible Singles and cross-fixture Multiples support full and partial Cashout. Cashout uses the latest posted price and a 3% discount. Edit Bet applies the full available cashout as credit toward a replacement ticket at the current odds in one transaction.

Eligible tickets also offer Auto Cashout. The wallet saves a threshold at or above a target amount or at or below a loss limit. The contract rechecks the available quote before paying the wallet. Removing a rule, manually cashing out, or settling the ticket clears the instruction. [Testnet receipt](docs/testnet-settlement-trace.md#auto-cashout-audit)

## Deployment and operation

1. Use a dedicated deployment account, a funded fixture registrar, and a distinct funded settlement signer. Supply public addresses and any necessary operator keys in a protected local environment using the variables in `.env.example`.
2. Run `forge build` and `node scripts/export-abi.mjs`. Deploy the reserve token, fixture registry and sportsbook in that order with `node --env-file=.env scripts/deploy-reserve-token.mjs`, `node --env-file=.env scripts/deploy-sports.mjs`, and `node --env-file=.env scripts/deploy-sportsbook.mjs`. Deploy `LiveSportsbook`, `LossSettlement` and `WinClaims` with `scripts/deploy-in-play.mjs`, `scripts/deploy-loss-settlement.mjs` and `scripts/deploy-win-claims.mjs` using the same environment. Fund the player sportsbook with `SPORTSBOOK_DEPLOYMENT_RECORD=deployments/sportsbook-in-play.json node --env-file=.env scripts/fund-reserve.mjs 2000000000` using the dedicated treasury. The scripts record confirmed deployments and stop on existing deployment records.
3. On Studio Next, use chain 61997 and the matching RC SDK. Run `node --env-file=.env scripts/deploy-studio.mjs`. Set `STUDIO_DEPLOYMENT_RECORD` to write a new deployment record while keeping the active record in place. Resume a submitted deployment by passing its Studio transaction hash. The deployment script checks schema, finalization, and execution.
4. Run `node scripts/import-fixtures.mjs --dry-run` to preview the two-day fixture feed. Run `node --env-file=.env scripts/import-fixtures.mjs` to publish. Repeated imports check fixture identity and compare the published odds before sending transactions.
5. The hosted settlement queue checks each fixture around full time and sends its identity to Studio. GenLayer fetches and corroborates the match evidence directly. The queue verifies the finalized transaction before certifying the verdict on LitVM. Users can claim their contract-calculated payout in My bets. The current LitVM registry permits certification from 90 minutes after kickoff. For manual recovery, run `npm run settle -- 1` with `STUDIO_OPERATOR_KEY` and `SETTLEMENT_KEY`, optionally passing the submitted Studio transaction hash.

### Always-on fixture imports

To run on Vercel Hobby for personal testnet use, configure the production-only secrets `REGISTRAR_KEY`, `SETTLEMENT_KEY`, `STUDIO_OPERATOR_KEY`, `RESERVE_SWEEP_KEY`, and a random `CRON_SECRET` of at least 16 characters. Deploy with `vercel --prod`. Six fixture import groups run daily between 01:00 and 07:00 Africa/Lagos. A recovery job runs at 06:00 and queues recently registered fixtures and reserve sweeps. Vercel may start each cron during its scheduled hour. Individual settlement checks use delayed Vercel Queue messages. The first check runs 90 minutes after kickoff. From 100 through 125 minutes after kickoff, checks run at 30-second intervals. A match summary signals when to submit the fixture to GenLayer. The resolver checks both ESPN views and requires two on-chain observations for a void. Follow-up jobs verify Studio finality and relay the verdict when the deployed registry allows certification. The reserve worker uses a separate gas-only account to settle losing tickets once LitVM can grade them. Keep the dedicated operator accounts funded with testnet gas. GitHub Actions are optional and unused.

Upcoming fixtures also get price checks one hour and 15 minutes before kickoff. The recovery job can check nearby fixtures immediately. The worker confirms the source fixture identity and publishes only changed, usable pre-match prices. An incomplete feed leaves the current offers available. A confirmed schedule change or early start suspends the offers. Prices remain locked for accepted tickets, and eligible Cashout quotes use the latest published odds.

Vercel checks operating gas near midnight Africa/Lagos and again during morning settlement recovery. The LitVM sponsor tops up the dedicated fixture registrar, odds publisher, certification signer, and reserve and cashout wallet when their balances drop below their configured minimums. Each wallet can receive one top-up per 24 hours. Fund the sponsor with test zkLTC to keep these transfers available. The same job checks the GenLayer Studio Next operator balance and logs when it needs test GEN. [Operator funding contract](deployments/refresh/operator-gas.json)

Open Odds history on a fixture to see full-time result prices from actual LitVM publications. Each row links to its transaction. The app loads history on demand and keeps log requests within LiteForge's 3,000-block limit.

Production uses the sportsbook address recorded in [the current deployment manifest](deployments/refresh/sportsbook.json). Set `IN_PLAY_SPORTSBOOK` to that address and configure `IN_PLAY_PRICE_KEY` for the workers. The pre-match worker mirrors offers onto the unified contract. During a match the in-play worker posts short-lived odds when the match summary and scoreboard agree. When a quote expires or trading pauses, users can follow the match and wait for the next verified quote. The same slip accepts eligible pre-match and live picks. [Reserve funding and contract history](docs/testnet-settlement-trace.md#reserve-for-the-unified-sportsbook)

### Tests and trust model

`npm test` covers faucet timing, approvals, kickoff lock, reserve accounting, rounding, authorization, supported selections, certification, voids, timeouts and redemption. Run `npx playwright install chromium` and `npm run test:e2e` for desktop and mobile checks against a local Anvil chain. The browser suite covers wallet connection, faucet, three-way total stake splitting, approval, accepted odds, cross-match slip persistence and redemption. It supplies the certified score at the relay boundary. Submitting a new historical check requires a funded Studio account and must occur within seven days of kickoff.

See the [public testnet settlement trace](docs/testnet-settlement-trace.md) for the fresh reserve funding and instructions to verify the deployed contracts.

Run `forge build`, then `node scripts/verify-deployments.mjs` to check the Glovaryn contracts against the public testnet deployments. The script checks the LitVM creation transactions, runtime bytecode and contract settings, plus the exact Python source in the finalized Studio Next deployment receipt. It uses no wallet or keys.

See [the architecture notes](docs/architecture.md) for source coverage, payout math and the trusted signer boundary.
