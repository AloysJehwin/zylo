/**
 * The agent's plan for one booking: the event, how many, which coin, the total, what it changed
 * from the ask, the checks that aren't clean, and the verdict. Quantity and coin re-plan on the
 * phone from the reads already made (no new reads, nothing sent). The only way forward to a
 * booking is "Approve booking", which opens the usual wallet handoff.
 */
import { router } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import type { AgentCheck } from '@zylo/sdk/browser';
import { Cover } from '../Cover';
import { PayWithPicker } from '../PayWithPicker';
import { Button, Icon, ListGroup, ListRow, Note, Stepper, Txt, styles as ui } from '../ui';
import { formatDay, formatTime, plural, relative, sameAddress } from '../../lib/format';
import { balanceText, money } from '../../lib/money';
import { planWith, useAgent, type AgentResult, type AgentTurn } from '../../state/agent';
import type { CoinChoice, PayWith } from '../../state/payWith';
import { useSession } from '../../state/session';
import { color, radius, space } from '../../theme/tokens';
import { StatusGlyph, statusWord } from './Trace';

type PlanResult = Extract<AgentResult, { kind: 'plan' }>;

function CheckLine({ c }: { c: AgentCheck }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }} accessible accessibilityLabel={`${c.label}: ${statusWord(c.status)}. ${c.detail}`}>
      <View style={{ width: 16, paddingTop: 2, alignItems: 'center' }}>
        <StatusGlyph status={c.status} size={14} />
      </View>
      <Txt variant="small" style={{ flex: 1 }}>
        <Txt variant="small" style={{ color: color.text }}>
          {c.label}
        </Txt>
        {c.detail ? ` · ${c.detail}` : ''}
      </Txt>
    </View>
  );
}

export function PlanCard({ turn, result }: { turn: AgentTurn; result: PlanResult }) {
  const agent = useAgent();
  const session = useSession();
  const { inputs, simulation } = result;
  const e = inputs.event;
  const a = inputs.allowance;
  // A sold-out plan can carry 0 tickets: keep the guest's ask for the stepper and a standing order.
  const [qty, setQty] = useState(Math.max(1, result.plan.quantity || inputs.intent.quantity || 1));
  const [coinAddr, setCoinAddr] = useState<string | null>(result.coin?.address ?? null);

  // Re-plan with the guest's changes (pure: same reads, new quantity / coin).
  const live = useMemo(() => {
    try {
      return planWith(inputs, qty, coinAddr);
    } catch {
      return null;
    }
  }, [inputs, qty, coinAddr]);
  const plan = live?.plan ?? result.plan;
  const coin = live?.coin?.token ?? result.coin;
  const shownQty = plan.quantity > 0 ? plan.quantity : qty;
  const amount = e.price * BigInt(shownQty);

  // The coin picker is the app's own PayWithPicker, fed from the balances the agent read.
  const choices: CoinChoice[] = inputs.coins.map((c) => ({ token: c.token, balance: c.balance, enough: c.balance === null ? null : c.balance >= amount }));
  const selected = choices.find((c) => coin && sameAddress(c.token.address, coin.address)) ?? null;
  const pay: PayWith = { choices, coin: selected?.token ?? null, selected, multi: e.anyUsd && choices.length > 1, error: undefined, pick: (addr) => setCoinAddr(addr) };

  const cap = a ? a.remaining : e.perWalletCap;
  const maxQty = Math.max(1, e.available > 0 ? Math.min(cap, e.available) : cap);
  const signedIn = session.signedIn && !!session.wallet;
  const watching = agent.watchingEvent(e.eventId);
  const failed = (id: AgentCheck['id']) => plan.checks.some((c) => c.id === id && c.status === 'fail');
  // Fewer tickets (or another coin) can fix a balance or price limit; nothing here fixes the rest.
  const adjustable = maxQty > 1 && !failed('agent-id') && !failed('limit') && !(failed('sale') && plan.verdict === 'blocked');
  const notClean = plan.checks.filter((c) => c.status !== 'ok');
  const passed = plan.checks.length - notClean.length;
  const short = pay.selected?.enough === false;
  const simFailed = simulation?.ok === false && qty === result.plan.quantity && (!coin || !result.coin || sameAddress(coin.address, result.coin.address));
  const totalText = amount === 0n ? 'Free' : money(amount, e.token);
  const coinsAsked = live?.note ?? result.coinNote;

  // ---------------------------------------------------------------- verdict
  let verdict: ReactNode;
  if (!signedIn && plan.verdict !== 'blocked') {
    verdict = (
      <Note tone="info" icon="smartphone" title={plan.verdict === 'ready' ? 'Bookable: link your phone to go on' : 'Link your phone to go on'}>
        {plan.reason ?? 'I checked the event. Once your phone is linked to your wallet I can check your Agent ID, your limit and your balance too.'}
      </Note>
    );
  } else if (plan.verdict === 'ready') {
    verdict = (
      <Note tone="ok" icon="check-circle" title={`Ready: ${plural(shownQty, 'ticket')} · ${totalText}`}>
        {notClean.length === 0 ? 'Every check passed.' : `${passed} of ${plan.checks.length} checks passed; the rest are notes, not blockers.`}
      </Note>
    );
  } else if (plan.verdict === 'watch') {
    verdict = (
      <Note tone="info" icon="eye" title="Not bookable yet">
        {plan.reason ?? 'It can become bookable later.'}
      </Note>
    );
  } else {
    verdict = (
      <Note tone="bad" icon="slash" title="Can’t book this one">
        {plan.reason ?? 'The contract would refuse this booking.'}
      </Note>
    );
  }

  // ---------------------------------------------------------------- actions
  let actions: ReactNode = null;
  if (!signedIn && plan.verdict !== 'blocked') {
    actions = <Button title={session.wallet ? 'Finish linking to book' : 'Link your phone to book'} icon="smartphone" size="lg" full onPress={() => router.push('/link')} />;
  } else if (plan.verdict === 'ready') {
    actions = (
      <View style={{ gap: space.md }}>
        {simFailed ? (
          <Note tone="bad" title="The contract would reject this" action={<Button size="sm" variant="secondary" title="Check again" icon="refresh-cw" onPress={() => agent.retry(turn.id)} />}>
            {simulation?.message ?? 'The simulation failed.'}
          </Note>
        ) : (
          <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
            <Icon name="shield" size={15} color={color.textMuted} style={{ marginTop: 2 }} />
            <Txt variant="small" style={{ flex: 1 }}>
              {`${simulation?.ok ? 'I prepared this booking and simulated it from your wallet.' : 'I prepared this booking; it’s simulated against the contract before your wallet sees it.'} Your wallet shows the exact transaction and asks you to confirm${simulation?.needsApprove && coin ? ` (first an approval of exactly ${money(amount, coin)}, then the booking)` : ''}. Zylo never signs.`}
            </Txt>
          </View>
        )}
        <Button
          title={short && coin ? `Not enough ${coin.symbol}` : 'Approve booking'}
          icon="check"
          size="lg"
          full
          disabled={simFailed || short || (e.anyUsd && !coin)}
          onPress={() => agent.approve(e, plan.quantity, coin)}
        />
      </View>
    );
  } else if (plan.verdict === 'watch') {
    actions = watching ? (
      <Note
        tone="ok"
        icon="eye"
        title="Watching"
        action={<Button size="sm" variant="ghost" title="Stop watching" onPress={() => agent.stopWatching(watching.id)} />}
      >
        {`I re-check ${plural(watching.quantity, 'ticket')} on new blocks while Zylo is open and tell you here as soon as you can book. Nothing is sent without your yes.`}
      </Note>
    ) : (
      <View style={{ gap: space.sm }}>
        <Button title="Watch and tell me" icon="eye" size="lg" full onPress={() => void agent.watch({ event: e, quantity: shownQty, coin, intent: inputs.intent })} />
        <Txt variant="small" style={{ textAlign: 'center' }}>
          I re-check on new blocks while Zylo is open. You still approve the booking yourself.
        </Txt>
      </View>
    );
  } else if (failed('agent-id')) {
    actions = (
      <Txt variant="small">
        Only wallets holding a Binance Agent ID can book Zylo events. That’s what keeps bots and scalpers out. Once this wallet holds one, ask me again.
      </Txt>
    );
  } else if (failed('limit')) {
    actions = <Button title="See your tickets" icon="credit-card" variant="secondary" onPress={() => router.push('/tickets')} />;
  } else if (failed('balance')) {
    actions = (
      <View style={{ gap: space.sm }}>
        <Txt variant="small">{`${pay.multi ? 'Pick another coin above, book fewer tickets, or top up' : adjustable ? 'Book fewer tickets, or top up' : 'Top up'} or swap in your own wallet, then check again.`}</Txt>
        <Button title="Check again" icon="refresh-cw" variant="secondary" onPress={() => agent.retry(turn.id)} />
      </View>
    );
  } else {
    actions = <Button title="Open the event" icon="arrow-right" variant="secondary" onPress={() => router.push(`/event/${e.eventId}`)} />;
  }

  const coinRowValue = coin ? coin.symbol : e.anyUsd ? 'Pick a coin' : e.token.symbol;
  const heldCoin = inputs.coins.find((c) => coin && sameAddress(c.token.address, coin.address));

  return (
    <View style={{ gap: space.md }}>
      <Pressable
        onPress={() => router.push(`/event/${e.eventId}`)}
        accessibilityRole="button"
        accessibilityLabel={`${e.name}, ${formatDay(e.startsAt)}. Open the event`}
        style={({ pressed }) => [ui.card, { flexDirection: 'row', alignItems: 'center', gap: space.lg, padding: space.md }, pressed && { backgroundColor: color.surfacePressed }]}
      >
        <Cover theme={e.theme} size={64} radius={radius.md} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Txt variant="small" style={{ color: e.theme.accent }}>
            {formatDay(e.startsAt)} · {formatTime(e.startsAt)}
          </Txt>
          <Txt variant="cardTitle" numberOfLines={2}>
            {e.name}
          </Txt>
          {e.venue && (
            <Txt variant="small" numberOfLines={1}>
              {e.venue}
            </Txt>
          )}
        </View>
        <Icon name="chevron-right" color={color.textFaint} />
      </Pressable>

      {verdict}

      <ListGroup>
        <ListRow
          icon="tag"
          label="Tickets"
          value={adjustable ? null : String(shownQty)}
          right={adjustable ? <Stepper value={qty} min={1} max={maxQty} onChange={setQty} label="Tickets" /> : undefined}
          detail={[adjustable ? `Up to ${maxQty} for this wallet${a ? '' : ' (your limit is checked once your wallet is linked)'}` : null, ...plan.adjustments].filter(Boolean).join(' ') || null}
        />
        {!pay.multi && (
          <ListRow
            icon="credit-card"
            label="Pay with"
            value={coinRowValue}
            detail={heldCoin?.balance != null && coin ? `${balanceText(heldCoin.balance, coin)} in your wallet` : null}
          />
        )}
        <ListRow icon="dollar-sign" label="Total" value={totalText} detail={amount > 0n ? 'Paid into escrow on the contract, not to the organizer directly.' : 'You pay only the network fee.'} />
        <ListRow
          icon="list"
          label="Checks"
          value={`${passed} of ${plan.checks.length} passed`}
          tone={plan.checks.some((c) => c.status === 'fail') ? 'bad' : notClean.some((c) => c.status === 'warn') ? 'warn' : notClean.length === 0 ? 'ok' : undefined}
        />
        {notClean.length > 0 && (
          <View style={{ paddingHorizontal: space.lg, paddingVertical: space.md, gap: 8, paddingLeft: 50 }}>
            {notClean.map((c) => (
              <CheckLine key={c.id} c={c} />
            ))}
          </View>
        )}
      </ListGroup>

      {pay.multi && <PayWithPicker pay={pay} amount={amount} hint={coinsAsked ?? 'Priced in US dollars. I picked a coin you hold; change it here.'} />}
      {!pay.multi && coinsAsked && <Txt variant="small">{coinsAsked}</Txt>}

      {actions}

      {watching && plan.verdict !== 'watch' && (
        <Txt variant="small">{`You’re also watching this event (asked ${relative(Math.floor(watching.createdAt / 1000), Math.floor(Date.now() / 1000))}).`}</Txt>
      )}
    </View>
  );
}
