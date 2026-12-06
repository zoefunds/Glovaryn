# Z-Market

Z-Market is a testnet football sportsbook for fixed-odds Singles, Multiples and System tickets. Users stake and redeem zUSDC on LitVM LiteForge. GenLayer Studio Next adjudicates regulation scores. All balances and payouts are testnet tokens.

[Open Z-Market](https://z--market.vercel.app/)

## Deployed contracts

| Contract | Network | Address |
| --- | --- | --- |
| zUSDC and faucet | LitVM LiteForge, 4441 | [0xb7f2a951dc4f153ed09cc6133b32517a5d89be14](https://explorer.testnet.liteforge.zeeve.net/address/0xb7f2a951dc4f153ed09cc6133b32517a5d89be14) |
| Earlier zUSDC | LitVM LiteForge, 4441 | [0x76128b04627b80d8e556568cc7fa7cb0eaf035fe](https://explorer.testnet.liteforge.zeeve.net/address/0x76128b04627b80d8e556568cc7fa7cb0eaf035fe) |
| SportsHub fixture registry | LitVM LiteForge, 4441 | [0xd9ed7d01fefc1740cb5244c713c15c518a1c198d](https://explorer.testnet.liteforge.zeeve.net/address/0xd9ed7d01fefc1740cb5244c713c15c518a1c198d) |
| Fixed-odds Sportsbook | LitVM LiteForge, 4441 | [0x604919f0ab7d0dedc74102d36c83bb5078714383](https://explorer.testnet.liteforge.zeeve.net/address/0x604919f0ab7d0dedc74102d36c83bb5078714383) |
| FootballResolver | GenLayer Studio Next preview, 61997 | [0x43B93e1Ff46EbA71e1007D5A36773C49D38F8658](https://explorer-studio-dev.genlayer.com/address/0x43B93e1Ff46EbA71e1007D5A36773C49D38F8658) |

The verified deployment transactions are recorded in [deployments](deployments/). The browser uses the Zeeve LiteForge endpoint and the Studio development preview's canonical API. Studio Next is the preview UI alias when enabled.

## Run locally

Install Node.js 24 LTS, npm, Foundry and Python 3. Run:

```sh
npm ci
npm run dev
npm run build
npm test
```

The frontend defaults to the deployed addresses. Copy `.env.example` to `.env.local` for public endpoint or contract overrides. Change the deployment block to match a custom SportsHub deployment. Use an injected wallet on LiteForge. Claim 1,000 zUSDC in the faucet every 72 hours. The faucet also offers a one-way 1:1 conversion for earlier wallet balances. Obtain zkLTC for gas from the [network faucet](https://faucet.testnet.liteforge.zeeve.net/).

## Market coverage

Ten domestic football leagues are listed in [shared/leagues.json](shared/leagues.json). Tap a price to add a selection. Singles default to one total stake split over all tickets, with an optional per-selection stake. Multiples take up to 50 picks. A compatible group of up to eight picks from one fixture uses one jointly calculated price and can be combined with other fixtures. System tickets split one total stake over every combination of the selected size, using up to 15 distinct fixtures. Bets close five minutes before kickoff.

Book bet copies a link that shares a draft's selections and ticket type. Opening the booking loads currently available odds from LitVM. The recipient supplies a stake and confirms placement in their wallet.

Public pre-match odds supply the listed results and goal totals where available. Z-Market models alternate totals, both teams to score, double chance, team goals and exact scores. LitVM uses the posted model to price same-match picks jointly. The sportsbook begins with a 2 billion testnet zUSDC reserve and locks each accepted potential return. The stake limit is 100 zUSDC per ticket, with payouts capped at 500 zUSDC. A void match has a multiplier of 1.00 in a Multiple or System combination. Earlier tickets and claims remain available in My bets through their original contracts. The match tracker shows reported score, clock, incidents and available event coordinates.

## Deployment and operation

1. Use a dedicated deployment account, a funded fixture registrar, and a distinct funded settlement signer. Supply public addresses and any necessary operator keys in a protected local environment using the variables in `.env.example`.
2. Run `forge build` and `node scripts/export-abi.mjs`. Use `deploy-litvm.mjs` and `deploy-sports.mjs` only when starting a new legacy token and fixture registry. Deploy the reserve token with `node --env-file=.env scripts/deploy-reserve-token.mjs` and the sportsbook with `node --env-file=.env scripts/deploy-sportsbook.mjs`. Fund the sportsbook with `node --env-file=.env scripts/fund-reserve.mjs 2000000000` using the dedicated treasury. The scripts record confirmed deployments and stop on existing deployment records.
3. On Studio Next, use chain 61997 and the matching RC SDK. Run `node --env-file=.env scripts/deploy-studio.mjs`. Resume a submitted deployment by passing its Studio transaction hash. The deployment script checks schema, finalization, and execution.
4. Run `node scripts/import-fixtures.mjs --dry-run` to preview the two-day fixture feed. Run `node --env-file=.env scripts/import-fixtures.mjs` to publish. Repeated imports check existing fixture and offer IDs before sending transactions.
5. The hosted settlement queue checks each fixture around full time and submits eligible results to Studio. It verifies the finalized transaction before certifying the score on LitVM. Users can claim their contract-calculated payout in My bets. The LitVM registry permits certification from two hours after kickoff. For manual recovery, run `npm run settle -- 1` with `STUDIO_OPERATOR_KEY` and `SETTLEMENT_KEY`, optionally passing the submitted Studio transaction hash.

### Always-on fixture imports

To run on Vercel Hobby for personal testnet use, configure the production-only secrets `REGISTRAR_KEY`, `SETTLEMENT_KEY`, `STUDIO_OPERATOR_KEY`, and a random `CRON_SECRET` of at least 16 characters. Deploy with `vercel --prod`. Fixture jobs run at 02:00 and 04:00 Africa/Lagos. A recovery job runs at 06:00 and queues recently registered fixtures. Vercel may start each cron during its scheduled hour. Individual settlement checks use delayed Vercel Queue messages. The first check runs 90 minutes after kickoff and retries roughly every minute near full time. A separate queue job checks Studio finality and relays the score. Keep the dedicated operator accounts funded with testnet gas. GitHub Actions are optional and unused.

### Tests and trust model

`npm test` covers faucet timing, approvals, kickoff lock, pool accounting, rounding, authorization, supported selections, certification, voids, timeouts and redemption. Run `npx playwright install chromium` and `npm run test:e2e` for desktop and mobile checks against a local Anvil chain. The browser test covers wallet connection, faucet, three-way total stake splitting, approval, accepted odds, cross-match slip persistence and redemption. It supplies the certified score at the relay boundary. The historical Studio verification checks a completed match and several legs against recorded score evidence. It requires a funded Studio account and a recent compatible match record because historical adjudication is bounded to seven days after kickoff.

See [the architecture notes](docs/architecture.md) for source coverage, payout math and the trusted signer boundary.
