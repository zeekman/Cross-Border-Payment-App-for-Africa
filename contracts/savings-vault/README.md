# Savings Vault Contract

## Emergency Mode State Machine

The savings vault features an admin-controlled emergency mode surface governed by six functions:
1. `announce_emergency`
2. `cancel_emergency`
3. `emergency_withdraw`
4. `activate_emergency`
5. `deactivate_emergency`
6. `emergency_return_funds`

### State Transition Diagram

The two emergency tracks are **independent**. There is no single linear
`Normal → Announced → Active → Normal` chain in the code:

- **Track A: withdrawal announcement** (`EmergencyWithdrawalAnnounced`, holds `t0` or `0`)
- **Track B: fund return** (`EmergencyActivated` bool + `EmergencyActivatedAt`, holds `t1` or `false`)

```
Track A (announcement)                         Track B (activation)

  Normal (A = 0)                                 Normal (B = false)
    |  announce_emergency(admin)                   |  activate_emergency(admin)
    |   no prerequisite; rejected if A != 0        |   no prerequisite; rejected if B = true
    v                                              v
  Announced (A = t0)                             Active (B = true, B_at = t1)
    |  cancel_emergency(admin)                     |  deactivate_emergency(admin)
    |   only while now <  t0 + 48h  -> A = 0       |   any time, no delay -> B = false
    |  emergency_withdraw(admin, user)             |  emergency_return_funds(admin, user)
    |   only while now >= t0 + 48h                |   only while now >= t1 + 48h
    v                                              v
  payout to user; A unchanged                    payout to user; B unchanged
  (user's vaults closed)                         (user's vaults closed)
```

### States & Invariants

1. **Normal**: `EmergencyWithdrawalAnnounced == 0` and `EmergencyActivated == false`.
   Deposits and withdrawals follow standard lock and penalty rules.

2. **Announced** (track A): `EmergencyWithdrawalAnnounced == t0 > 0`.
   - Set by `announce_emergency(admin)`; a second announce panics with `EmergencyAlreadyAnnounced`.
   - `cancel_emergency(admin)` clears it, only before `t0 + 48h`
     (otherwise `EmergencyDelayElapsed`). Cancel does not touch track B.
   - `emergency_withdraw(admin, user)` is allowed from `t0 + 48h` (otherwise
     `EmergencyDelayActive`). It leaves track A set, so further users can be paid while it stands.

3. **Active** (track B): `EmergencyActivated == true`, `EmergencyActivatedAt == t1`.
   - Set by `activate_emergency(admin)`. It does **not** require a prior announcement.
     A second activate panics with `EmergencyAlreadyActive`.
   - `deactivate_emergency(admin)` clears it with no delay (`NoEmergencyActive` if not active).
     Track B then reads as Normal, and `activate_emergency` may be called again immediately.
     The new activation restarts the 48h clock. No announcement window is re-imposed.
   - `emergency_return_funds(admin, user)` is allowed from `t1 + 48h`
     (otherwise `EmergencyReturnTooEarly`).

### Transition Rules at a Glance

| Call | Requires | Timing | Effect | Event |
|---|---|---|---|---|
| `announce_emergency` | A = 0 | none | A = now | `EmergencyAnnounced` |
| `cancel_emergency` | A set | now < t0 + 48h | A = 0 | `EmergencyCancelled` |
| `emergency_withdraw` | A set | now >= t0 + 48h | close user's vaults, pay user | `EmergencyWithdrawn` |
| `activate_emergency` | B = false | none | B = true, B_at = now | `EmergencyActivated` |
| `deactivate_emergency` | B = true | none | B = false | `EmergencyCancelled` (see note) |
| `emergency_return_funds` | B = true | now >= t1 + 48h | close user's vaults, pay user | `EmergencyFundsReturned` |

Note: `deactivate_emergency` reuses the `EmergencyCancelled` event name that
`cancel_emergency` emits. Monitoring must tell them apart by the state it reads, or the
event should be renamed.

### Deposits and Payouts During an Emergency

- While either track is set (`EmergencyWithdrawalAnnounced > 0` or `EmergencyActivated == true`),
  `deposit` fails with `DepositsDisabled`. Deposits reopen only when
  both tracks are clear, so cancelling A does not reopen deposits while B is still active.
  The rejection is `DepositsDisabled` (12). Normal `withdraw` is never blocked.

### Payout Recipient & Double-Payout Guarantees

- Both `emergency_withdraw` and `emergency_return_funds` pay the `user` argument, and that is the
  vault owner. The admin cannot direct funds to any other address. `close_all_vaults` transfers
  only to `user`.
- A vault cannot be paid twice. The first payout deletes all of the user's vault records. A
  second call panics with `NoBalanceToWithdraw` (`emergency_withdraw`) or `NoBalanceToReturn`
  (`emergency_return_funds`), and `withdraw` panics with `No vault found for user`.

### Events for Monitoring

| Event | Fields | Emitted by |
|---|---|---|
| `EmergencyAnnounced` | `admin`, `timestamp` | `announce_emergency` |
| `EmergencyCancelled` | `admin`, `timestamp` | `cancel_emergency`, `deactivate_emergency` |
| `EmergencyActivated` | `admin`, `timestamp` | `activate_emergency` |
| `EmergencyWithdrawn` | `admin`, `user`, `amount`, `principal`, `interest`, `yield_amount`, `timestamp` | `emergency_withdraw` |
| `EmergencyFundsReturned` | `admin`, `user`, `amount`, `principal`, `interest`, `yield_amount`, `timestamp` | `emergency_return_funds` |

Only the two payout events carry `user`. The state transitions identify the admin and
timestamp only.

### Kill Switches: Governance Pause vs. Emergency Mode

The contract has **two independent kill switches**. Both stop money from flowing *in*,
but neither ever blocks money from flowing *out*.

| | Governance pause | Emergency mode |
|---|---|---|
| Trigger | `pause(admin)` / `unpause(admin)` | `announce_emergency(admin)` / `activate_emergency(admin)` |
| Check | `governance::require_not_paused(&env)` | `assert_accepting_deposits(&env)` |
| Blocks `deposit` | yes, panics with `Contract is paused` | yes, panics with `deposits disabled: emergency in progress` |
| Blocks `withdraw` | no | no |
| Blocks `emergency_withdraw` / `emergency_return_funds` | no | no (these are the emergency exit paths) |
| Blocks `claim_yield` | no | no |
| Cleared by | `unpause(admin)` | `cancel_emergency(admin)` / `deactivate_emergency(admin)` |

- `deposit` runs **both** checks, governance pause first, then the emergency check, so a
  paused contract rejects deposits even when no emergency is in progress, and vice versa.
- Exit paths (`withdraw`, `emergency_withdraw`, `emergency_return_funds`, `claim_yield`)
  deliberately ignore both switches: users must always be able to get their funds out,
  including while the admin is trying to freeze the contract.
- `is_paused()` reports the governance pause flag only. It does **not** reflect the
  emergency flags; use the emergency state getters (e.g. `EmergencyWithdrawalAnnounced`,
  `EmergencyActivated`) to observe those. `assert_accepting_deposits` is the single
  predicate that combines both: it panics if the contract is paused *or* an emergency is
  announced/active, so the two switches always agree on whether deposits are accepted.
- `emergency_withdraw` and `emergency_return_funds` first accrue interest up to the current
  time, then pay the user, for all of their vaults: principal + accrued interest (taken from
  `InterestReserve`, capped at what the reserve holds, with an `InsufficientReserve` event for
  any shortfall) + unclaimed `YieldAccrued(user)`. `TotalLocked` drops by the principal and
  `InterestReserve` by the interest paid, so accounting stays consistent (SC-037).

### Mutual Exclusivity & Safety

- `emergency_withdraw` and `emergency_return_funds` are mutually exclusive per user. Either one deletes all of the user's vault records. A later call to either function, or to `withdraw` for a closed vault, finds nothing to pay out and fails with a typed error (below).

### Invalid Transitions (typed errors)

| Call | Condition | Error |
|---|---|---|
| `announce_emergency` | already announced | `EmergencyAlreadyAnnounced` (13) |
| `cancel_emergency` | not announced | `NoEmergencyAnnounced` (14) |
| `cancel_emergency` | `now >= t0 + 48h` | `EmergencyDelayElapsed` (16) |
| `emergency_withdraw` | not announced | `NoEmergencyAnnounced` (14) |
| `emergency_withdraw` | `now < t0 + 48h` | `EmergencyDelayActive` (15) |
| `emergency_withdraw` | user has no vaults | `NoBalanceToWithdraw` (20) |
| `activate_emergency` | already active | `EmergencyAlreadyActive` (17) |
| `deactivate_emergency` | not active | `NoEmergencyActive` (18) |
| `emergency_return_funds` | not active | `NoEmergencyActive` (18) |
| `emergency_return_funds` | `now < t1 + 48h` | `EmergencyReturnTooEarly` (19) |
| `emergency_return_funds` | user has no vaults | `NoBalanceToReturn` (21) |
| any emergency call | non-admin caller | `Unauthorized` (3) |
| `deposit` | either track set | `DepositsDisabled` (12) |
| `withdraw` on a closed vault | vault removed | `VaultNotFound` (4) |

## Overview
The Savings Vault contract allows users to deposit tokens for fixed periods, earn interest over time, and participate in platform yield distributions.

### Vaults

Every `deposit(user, amount, unlock_time)` opens a **new, independent vault** and
returns its `vault_id` (mirroring the backend's `savings_vaults` rows, each with its
own `lock_period_days`). A later deposit never changes the unlock time of funds the
user already holds in other vaults.

- `set_interest_rate(admin, rate_bps)` is the only rate setter (`update_interest_rate` was removed).
  Each change is checkpointed, so interest already earned is accrued at the rate in force when it was earned.
- `withdraw(user, vault_id, amount)` / `accrue_interest(user, vault_id)` act on one vault;
  the early-withdrawal penalty depends only on that vault's `unlock_time`.
- `get_vault(user, vault_id)`, `get_unlock_time(user, vault_id)` read one vault;
  `get_vault_ids(user)` lists open vaults and `get_vaults(user, start, limit)`
  returns a page of `(vault_id, Vault)` pairs.
- `get_balance(user)` returns the user's total principal from a running
  `UserTotal(user)` entry updated on every deposit / withdrawal, so it reads a
  constant number of entries no matter how many vaults the user holds (SC-208).
- A user may hold at most **`MAX_VAULTS_PER_USER` = 50** open vaults. A further
  `deposit` panics with `vault limit reached: max 50 open vaults per user` until a
  vault is fully withdrawn.
- A vault is deleted once its principal and accrued interest are both zero.
- Exits (`withdraw`, `emergency_withdraw`, `emergency_return_funds`,
  `claim_yield`) follow Checks-Effects-Interactions (SC-209): the vault,
  `TotalLocked`, `UserTotal`, interest reserve and yield balances are all written
  before any token transfer, so other contracts never observe a `TotalLocked`
  that includes funds already paid out. `get_interest_reserve_balance()` exposes
  the reserve for the solvency invariant `token balance >= TotalLocked + reserve`.

## Storage & TTL

Soroban persistent entries expire unless their TTL is extended. The savings vault
extends the TTL of every persistent key it writes, and exposes permissionless
`extend_ttl(...)` helpers so anyone can keep records alive without waiting for a
user action.

| Key | Storage type | TTL policy |
|---|---|---|
| `Vault(user, vault_id)` | persistent | Extended on every write (deposit, withdraw, accrue_interest, claim_yield, emergency payout) and on reads where economical. Threshold = `TTL_THRESHOLD`, extend-to = `TTL_EXTEND_TO`. |
| `VaultIds(user)` | persistent | Extended on every deposit / vault removal. Same threshold / extend-to as `Vault`. |
| `UserTotal(user)` | persistent | Extended on every deposit / withdrawal that updates the running total. Same threshold / extend-to as `Vault`. |
| `YieldAccrued(user)` | persistent | Extended on `distribute_yield`, `claim_yield` and emergency payouts. Same threshold / extend-to as `Vault`. |
| `TotalLocked` | persistent | Extended on every deposit / withdrawal / emergency payout. Same threshold / extend-to as `Vault`. |
| `InterestReserve` | persistent | Extended on `fund_interest_reserve`, interest accrual and payouts. Same threshold / extend-to as `Vault`. |
| `InterestRate` / rate checkpoints | persistent | Extended on `set_interest_rate` and on accrual reads. Same threshold / extend-to as `Vault`. |
| `EmergencyWithdrawalAnnounced`, `EmergencyActivated`, `EmergencyActivatedAt` | persistent | Extended on every emergency state transition and on the corresponding getters. Same threshold / extend-to as `Vault`. |
| `Paused` (governance pause flag) | persistent | Extended on `pause` / `unpause` and on `is_paused`. Same threshold / extend-to as `Vault`. |
| `Admin`, distributor addresses | instance | Bumped via `bump_instance` on every entry point. |

### Long-lock vaults and TTL

A vault with `unlock_time` at the maximum lock bound (`update_lock_bounds` allows long
`max_secs`) can still be withdrawn after the lock expires **without manual restoration**,
provided the entry has been kept alive. Because persistent entries are only extended when
touched, a vault that sits untouched for longer than its TTL will be archived. To keep
long-lock vaults alive, either:

- call `accrue_interest(user, vault_id)` periodically (it extends the vault's TTL as a
  side effect of the accrual write), or
- call the permissionless `extend_ttl(...)` helper for the user's vaults.

Operators and integrators are expected to run one of these periodically (well inside the
TTL window) for any vault whose lock period approaches or exceeds the TTL.

## Operational Runbooks

### SC-036: Fee / Distributor Key Loss & Rotation Runbook

The savings vault relies on authorized distributor addresses:
- **Fee Distributor (`fund_interest_reserve`)**: Address authorized to top up the platform interest reserve pool.
- **Yield Distributor (`distribute_yield`)**: Address authorized to push platform fee yield allocations to vault holders.

#### Incident Scenario
A distributor key (private key or hot wallet) is compromised, lost, or needs scheduled rotation.

#### Immediate Response & Key Rotation
1. **Identify the compromised key** and halt any off-chain automated scripts using it to distribute yield or fund reserves.
2. **Admin Key Authorization**: As long as the admin key is intact, call `set_fee_distributor` and/or `set_yield_distributor` from the admin address to reassign the authorized distributor to a secure new address:
   - `client.set_fee_distributor(&admin, &new_distributor_address)`
   - `client.set_yield_distributor(&admin, &new_distributor_address)`
3. **Execution Latency**: Reassignment takes effect immediately upon transaction inclusion on the Stellar ledger (typically ~5 seconds ledger close time). No timelock or multi-day delay is imposed on distributor rotation, ensuring rapid containment during an incident.

#### Status of Existing User Funds & Accrued Yield
- **No Interruption to User Yield**: Already-accrued interest (`vault.accrued_interest`) and claimed/unclaimed user balances are stored on-ledger in persistent contract storage. Rotating the distributor address does **not** reset or pause user withdrawals, interest claims (`claim_yield`), or standard principal withdrawals (`withdraw`).
- **Safety of Reserves**: The distributor key can only deposit funds into the contract via `fund_interest_reserve` or `distribute_yield`. It has no privilege to drain user principal or siphon off reserve funds.

### SC-035: Yield Accrual Model & Flash-Deposit Analysis
- **Yield & Interest Accrual Model**: Interest accrual (`accrue_interest`) is strictly **time-weighted** continuously based on elapsed seconds:
  $$\text{interest} = \frac{\text{balance} \times \text{rate\_bps} \times \Delta t}{10000 \times \text{SECONDS\_PER\_YEAR}}$$
- Depositing immediately prior to an accrual period and withdrawing immediately after captures only interest proportional to the elapsed seconds ($\Delta t$), making "flash deposit" gaming unviable.
- **Rounding**: interest is floored (`checked_div`), so rounding favours the **platform**, by less than one unit per accrual. If an accrual rounds to zero, `last_accrue_time` is not advanced, so the unpaid fraction is folded into the next accrual instead of being lost.
- **Penalty rounding**: `penalty = amount * penalty_bps / 10_000` is floored, so rounding favours the **user**. `penalty_bps` must be `<= 10000` (enforced at `initialize`). The withdrawal payout is `amount - penalty` plus settled interest, so principal plus penalty equals the withdrawn amount exactly.

### SC-033: Emergency Mode & Recovery
- The admin can announce a withdrawal (`announce_emergency`) and, separately, activate emergency mode (`activate_emergency`). Each track has a 48-hour delay before its payout function (`emergency_withdraw` / `emergency_return_funds`) can run. See "Emergency Mode State Machine" above for the full rules.
