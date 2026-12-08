/**
 * Which coin pays: the event's options (BNB events → BNB, nothing to pick), the wallet's
 * balance of each, and the guest's pick. Until the guest picks, the first coin with enough
 * balance is chosen (else the first coin).
 */
import { useState } from 'react';
import type { Address } from 'viem';
import type { TokenInfo } from '@zylo/sdk/browser';
import type { EventView } from '../chain/reads';
import { sameAddress } from '../lib/format';
import { useCoinBalances, usePaymentOptions } from './queries';

export interface CoinChoice {
  token: TokenInfo;
  /** null while loading, or when nothing is checked (BNB, no wallet) */
  balance: bigint | null;
  /** balance covers the amount; null when unknown */
  enough: boolean | null;
}

export interface PayWith {
  /** every coin the event takes; empty while the list loads */
  choices: CoinChoice[];
  /** the coin that pays; null until the list loads (US-dollar events) */
  coin: TokenInfo | null;
  selected: CoinChoice | null;
  /** more than one coin to pick from */
  multi: boolean;
  /** the accepted coins couldn't be read */
  error: unknown;
  pick(address: Address): void;
}

export function usePayWith(e: EventView | undefined, wallet: Address | null, spender: Address | null, amount: bigint): PayWith {
  // BNB and single-token events need no read: the event's own coin pays.
  const fixed = e && !e.anyUsd ? [e.token] : undefined;
  const opts = usePaymentOptions(e, !!e?.anyUsd);
  const tokens = fixed ?? opts.data;
  // BNB keeps today's flow: no balance check, the wallet's own preview covers it.
  const check = tokens && !(tokens.length === 1 && tokens[0]?.native) ? tokens : undefined;
  const balances = useCoinBalances(wallet, check, spender);
  const [picked, setPicked] = useState<Address | null>(null);

  const choices: CoinChoice[] = (tokens ?? []).map((token) => {
    const b = balances.data?.find((x) => sameAddress(x.token.address, token.address));
    return { token, balance: b ? b.balance : null, enough: b ? b.balance >= amount : null };
  });
  const auto = choices.find((c) => c.enough === true) ?? choices[0] ?? null;
  const selected = (picked ? choices.find((c) => sameAddress(c.token.address, picked)) : undefined) ?? auto;

  return {
    choices,
    coin: selected?.token ?? null,
    selected,
    multi: choices.length > 1,
    error: fixed ? undefined : opts.error,
    pick: setPicked,
  };
}
