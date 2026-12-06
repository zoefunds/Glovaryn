# Z-Market

Z-Market is a testnet football sportsbook for fixed-odds Singles, Multiples and System tickets. Users stake and redeem zUSDC on LitVM LiteForge. GenLayer Studio Next adjudicates regulation scores. All balances and payouts are testnet tokens.

[Open Z-Market](https://z--market.vercel.app/)

## Deployed contracts

| Contract | Network | Address |
| --- | --- | --- |
| zUSDC and faucet | LitVM LiteForge, 4441 | [0xb37cf7424962442fb90cfd98f3f1be15be2fb7a7](https://explorer.testnet.liteforge.zeeve.net/address/0xb37cf7424962442fb90cfd98f3f1be15be2fb7a7) |
| SportsHub fixture registry | LitVM LiteForge, 4441 | [0x228f7432092937b5df560bf919bed525a5ea7918](https://explorer.testnet.liteforge.zeeve.net/address/0x228f7432092937b5df560bf919bed525a5ea7918) |
| Fixed-odds Sportsbook | LitVM LiteForge, 4441 | [0x7a99d36e3f1b305d29813f465da493e483f92241](https://explorer.testnet.liteforge.zeeve.net/address/0x7a99d36e3f1b305d29813f465da493e483f92241) |
| Expanded In-play Sportsbook (staged) | LitVM LiteForge, 4441 | [0x4b33f48fdeebeaaec3d3da6bc8a09fb98fdb4b31](https://explorer.testnet.liteforge.zeeve.net/address/0x4b33f48fdeebeaaec3d3da6bc8a09fb98fdb4b31) |
| FootballResolver | GenLayer Studio Next preview, 61997 | [0xA2a1a9606fdC56a1a748C0c8C8c8971805f6Df02](https://explorer-studio-dev.genlayer.com/address/0xA2a1a9606fdC56a1a748C0c8C8c8971805f6Df02) |

The verified deployment transactions are recorded in [deployments](deployments/). The browser uses the Zeeve LiteForge endpoint and the Studio development preview's canonical API. Studio Next is the preview UI alias when enabled.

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

The public registry currently supports ten domestic football leagues. The expanded testnet deployments support 40 competitions, including the UEFA and CAF Champions Leagues, the FA Cup, the FIFA World Cup, and the Nigeria Premier Football League. Fixtures with unavailable qualifying odds remain unpriced. See [the competition catalog](shared/leagues.json), [staged registry](deployments/sports-expanded.json), [staged sportsbook](deployments/sportsbook-expanded.json), and [staged resolver](deployments/football-studio-expanded.json).

Tap a price to add a selection. Singles default to one total stake split over all tickets, with an optional per-selection stake. Multiples take up to 50 picks. A compatible group of up to eight picks from one fixture uses one jointly calculated price and can be combined with other fixtures. System tickets split one total stake over every combination of the selected size, using up to 15 distinct fixtures. Bets close five minutes before kickoff.

Book bet copies a link that shares a draft's selections and ticket type. Opening the booking loads currently available odds from LitVM. The recipient supplies a stake and confirms placement in their wallet. The fixture registry address identifies each booking and saved slip so a fresh deployment starts with a clean slate.

Public pre-match odds supply the listed results and goal totals where available. Z-Market models alternate totals, both teams to score, double chance, team goals and exact scores. LitVM uses the posted model to price same-match picks jointly. The sportsbook starts with a 2 billion testnet zUSDC reserve and locks each accepted potential return. A ticket can stake up to 100 zUSDC. Its potential payout must be fully covered before the contract takes the stake. A void match has a multiplier of 1.00 in a Multiple or System combination. The match tracker shows reported score, clock, incidents and available event coordinates.

My bets offers full and partial pre-match Cashout for eligible Singles and cross-fixture Multiples. Cashout uses the latest posted pre-match price and a 3% discount. Edit Bet applies the full available cashout as credit toward a replacement ticket at the current odds in one transaction. The previous test round's balances, bet history and bookings stay separate from the fresh site. [Previous sportsbook contract](https://explorer.testnet.liteforge.zeeve.net/address/0x604919f0ab7d0dedc74102d36c83bb5078714383)

## Deployment and operation

1. Use a dedicated deployment account, a funded fixture registrar, and a distinct funded settlement signer. Supply public addresses and any necessary operator keys in a protected local environment using the variables in `.env.example`.
2. Run `forge build` and `node scripts/export-abi.mjs`. Deploy the reserve token, fixture registry and sportsbook in that order with `node --env-file=.env scripts/deploy-reserve-token.mjs`, `node --env-file=.env scripts/deploy-sports.mjs`, and `node --env-file=.env scripts/deploy-sportsbook.mjs`. Fund the sportsbook with `node --env-file=.env scripts/fund-reserve.mjs 2000000000` using the dedicated treasury. The scripts record confirmed deployments and stop on existing deployment records.
3. On Studio Next, use chain 61997 and the matching RC SDK. Run `node --env-file=.env scripts/deploy-studio.mjs`. Set `STUDIO_DEPLOYMENT_RECORD` to write a new deployment record while keeping the active record in place. Resume a submitted deployment by passing its Studio transaction hash. The deployment script checks schema, finalization, and execution.
4. Run `node scripts/import-fixtures.mjs --dry-run` to preview the two-day fixture feed. Run `node --env-file=.env scripts/import-fixtures.mjs` to publish. Repeated imports check existing fixture and offer IDs before sending transactions.
5. The hosted settlement queue checks each fixture around full time and submits eligible results to Studio. It verifies the finalized transaction before certifying the score on LitVM. Users can claim their contract-calculated payout in My bets. The LitVM registry permits certification from two hours after kickoff. For manual recovery, run `npm run settle -- 1` with `STUDIO_OPERATOR_KEY` and `SETTLEMENT_KEY`, optionally passing the submitted Studio transaction hash.

### Always-on fixture imports

To run on Vercel Hobby for personal testnet use, configure the production-only secrets `REGISTRAR_KEY`, `SETTLEMENT_KEY`, `STUDIO_OPERATOR_KEY`, and a random `CRON_SECRET` of at least 16 characters. Deploy with `vercel --prod`. Fixture jobs run at 02:00 and 04:00 Africa/Lagos. A recovery job runs at 06:00 and queues recently registered fixtures. Vercel may start each cron during its scheduled hour. Individual settlement checks use delayed Vercel Queue messages. The first check runs 90 minutes after kickoff. From 100 through 125 minutes after kickoff, checks run at 30-second intervals and submit once both feed records agree on the result. Follow-up jobs verify Studio finality and relay the score when the deployed registry allows certification. Keep the dedicated operator accounts funded with testnet gas. GitHub Actions are optional and unused.

Upcoming fixtures also get price checks one hour and 15 minutes before kickoff. The recovery job can check nearby fixtures immediately. The worker confirms the source fixture identity and publishes only changed, usable pre-match prices. An incomplete feed leaves the current offers available. A confirmed schedule change or early start suspends the offers. Prices remain locked for accepted tickets, and eligible Cashout quotes use the latest published odds.

The in-play worker runs in read-only audit mode. The staged contract uses the same fixture registry and zUSDC. In-play staking opens after the live feed is verified and a reserve is funded.

### Tests and trust model

`npm test` covers faucet timing, approvals, kickoff lock, pool accounting, rounding, authorization, supported selections, certification, voids, timeouts and redemption. Run `npx playwright install chromium` and `npm run test:e2e` for desktop and mobile checks against a local Anvil chain. The browser test covers wallet connection, faucet, three-way total stake splitting, approval, accepted odds, cross-match slip persistence and redemption. It supplies the certified score at the relay boundary. The historical Studio verification checks a completed match and several legs against recorded score evidence. It requires a funded Studio account and a recent compatible match record because historical adjudication is bounded to seven days after kickoff.

See the [public testnet settlement trace](docs/testnet-settlement-trace.md) for the reserve funding, real tickets, and instructions to verify the receipts.

See [the architecture notes](docs/architecture.md) for source coverage, payout math and the trusted signer boundary.
