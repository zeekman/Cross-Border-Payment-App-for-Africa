# Fee Distributor Contract

On-chain platform fee accumulation and withdrawal for AfriPay. Each
`deposit_fee` splits the deposit between the platform treasury
(`AccumulatedFees(token)`) and the agent reward pool (`AgentPoolFees(token)`)
according to `split_bps`.

## Functions

- `initialize(admin, split_bps)` — `split_bps` must be `<= 5000`.
- `deposit_fee(...)` — any caller (typically the backend service account).
- `get_accumulated_fees`, `get_all_accumulated_fees`, `get_agent_pool_fees` — public.
- `withdraw_fees` — admin only.
- `update_split` — admin only; same `<= 5000` bound.
- `add_fee_token` / `remove_fee_token` — admin only.

## Rounding

- `agent_portion = amount * split_bps / 10_000`, floored.
- `platform_portion = amount - agent_portion`, so rounding favours the
  **platform**. The agent pool never receives more than the exact basis-point
  share, and the one-unit remainder goes to the treasury.
- `platform_portion + agent_portion == amount` exactly for every deposit, so no
  units are created or destroyed.
