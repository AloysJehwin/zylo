import { useId, useState, type ReactNode } from 'react';
import type { Address, Hash, TransactionReceipt } from 'viem';
import { bawPreviewCommand, callName, castSendCommand, type PreparedCall } from '../lib/calls.ts';
import { publicClient } from '../lib/chain.ts';
import { network } from '../lib/config.ts';
import { explainError } from '../lib/errors.ts';
import { addressEq, formatBnb } from '../lib/format.ts';
import { useChainTick } from '../lib/hooks.tsx';
import { sendPreparedCall, useWallet } from '../lib/wallet.tsx';
import { Icon } from './Icon.tsx';
import { AddressText, CopyBlock, Note, TabPanel, Tabs, TxLink } from './ui.tsx';

type Way = 'assistant' | 'cli' | 'browser' | 'dev';

type SendState =
  | { kind: 'idle' }
  | { kind: 'wallet' }
  | { kind: 'pending'; hash: Hash }
  | { kind: 'confirmed'; hash: Hash; detail: string | null }
  | { kind: 'error'; message: string; hash?: Hash };

/**
 * The ways to complete a prepared (already simulated) Zylo call: ask an assistant with the Zylo
 * skill, run the CLI yourself, or send from a browser wallet (plus `cast` on the dev chain).
 * The console never signs; every path ends in the wallet owner's own confirmation.
 */
export function ActionPanel({
  call,
  from,
  assistantPrompt,
  cliCommand,
  watchingText,
  onConfirmed,
  describeReceipt,
  footer,
}: {
  call: PreparedCall;
  from: Address;
  assistantPrompt: string;
  cliCommand?: string;
  watchingText?: string;
  onConfirmed?(hash: Hash): void;
  /** one line about what the confirmed call did (e.g. "Paid out $5 USDT."), shown with the receipt */
  describeReceipt?(receipt: TransactionReceipt): string | null;
  footer?: ReactNode;
}) {
  const wallet = useWallet();
  const { bump } = useChainTick();
  const defaultWay: Way = wallet.account ? 'browser' : network.isLocal ? 'dev' : 'assistant';
  const [way, setWay] = useState<Way>(defaultWay);
  const [send, setSend] = useState<SendState>({ kind: 'idle' });
  const scope = useId();

  const tabs: { id: Way; label: string; icon: 'chat' | 'terminal' | 'wallet' | 'key' }[] = [
    { id: 'assistant', label: 'Assistant', icon: 'chat' },
    { id: 'cli', label: 'CLI', icon: 'terminal' },
    { id: 'browser', label: 'Browser wallet', icon: 'wallet' },
  ];
  if (network.isLocal) tabs.push({ id: 'dev', label: 'Dev chain', icon: 'key' });

  const sendWithWallet = async () => {
    if (!wallet.selected || !wallet.account) return;
    setSend({ kind: 'wallet' });
    let hash: Hash | undefined;
    try {
      hash = await sendPreparedCall(wallet.selected.provider, wallet.account, call);
      setSend({ kind: 'pending', hash });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, pollingInterval: 1_000 });
      if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted.');
      let detail: string | null = null;
      try {
        detail = describeReceipt?.(receipt) ?? null;
      } catch {
        detail = null;
      }
      setSend({ kind: 'confirmed', hash, detail });
      bump();
      onConfirmed?.(hash);
    } catch (e) {
      setSend({ kind: 'error', message: explainError(e).message, hash });
    }
  };

  const agenticUnsupported = !network.bawChainId;
  const watching = watchingText && (
    <p className="flex items-center gap-2 text-sm text-[var(--t-muted)]" aria-live="polite">
      <span className="live-dot is-busy text-[var(--t-accent)]" aria-hidden="true" />
      {watchingText}
    </p>
  );

  return (
    <div className="card rise-in overflow-hidden">
      <div className="flex items-start gap-3 px-4 pt-4 sm:px-5">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--t-ok-bg)] text-[var(--t-ok)]">
          <Icon name="check" size={15} />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium">Checked against the chain. Nothing has been sent.</p>
          <p className="mt-0.5 text-sm text-[var(--t-muted)]">{call.summary}</p>
        </div>
      </div>
      <div className="mt-2 px-2 sm:px-3">
        <Tabs<Way> tabs={tabs} value={way} onChange={setWay} label="Ways to complete this call" scope={scope} />
      </div>
      <div className="px-4 pb-5 sm:px-5">
        {way === 'assistant' && (
          <TabPanel id="assistant" scope={scope} className="pt-4">
            <div className="space-y-4">
              <p className="text-sm text-[var(--t-muted)]">
                Paste this into Claude (or any assistant with the Zylo and Binance Agentic Wallet skills). It prepares the same call, shows you the wallet preview, and only executes after you say yes.
              </p>
              <CopyBlock label="Prompt" text={assistantPrompt} />
              {agenticUnsupported && <Note tone="warn">The Agentic Wallet supports BSC mainnet only. This console reads {network.label}, so use a browser wallet or the dev chain here.</Note>}
              {watching}
            </div>
          </TabPanel>
        )}
        {way === 'cli' && (
          <TabPanel id="cli" scope={scope} className="pt-4">
            <div className="space-y-4">
              {cliCommand && <CopyBlock label="Zylo CLI (prepares, previews, asks you to confirm)" text={cliCommand} />}
              <CopyBlock label={cliCommand ? 'Or preview the raw call with the Agentic Wallet' : 'Preview with the Agentic Wallet'} text={bawPreviewCommand(call, from)} />
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-[var(--t-muted)]">
                <li>
                  Check the preview: contract <span className="font-mono">{call.to.slice(0, 10)}…</span>, value {call.value > 0n ? formatBnb(call.value) : '0'}, the simulation result and every risk line.
                </li>
                <li>
                  Only if it matches, run <code className="font-mono text-[var(--t-fg)]">baw contract-call execute --requestId &lt;id&gt; --json</code>.
                </li>
                <li>If it says PENDING_CONFIRMATION, approve it in the Binance app.</li>
              </ol>
              {agenticUnsupported && <Note tone="warn">The Agentic Wallet supports BSC mainnet only; this console reads {network.label}. The commands are shown for reference.</Note>}
              {watching}
            </div>
          </TabPanel>
        )}
        {way === 'browser' && (
          <TabPanel id="browser" scope={scope} className="pt-4">
            <div className="space-y-4">
              {!wallet.account ? (
                <>
                  <p className="text-sm text-[var(--t-muted)]">MetaMask, Binance Web3 Wallet or any EIP-1193 extension. The call is simulated again, then your wallet asks you to confirm.</p>
                  <button type="button" className="btn btn-primary" onClick={() => wallet.connect()} disabled={wallet.connecting}>
                    <Icon name="wallet" /> {wallet.connecting ? 'Connecting…' : 'Connect browser wallet'}
                  </button>
                  {wallet.error && <Note tone="bad">{wallet.error}</Note>}
                </>
              ) : (
                <>
                  {!addressEq(wallet.account, from) && (
                    <Note tone="warn">
                      Your browser wallet is <AddressText address={wallet.account} /> but you are signed in as <AddressText address={from} />. The call would run as the browser wallet.
                    </Note>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    <button type="button" className="btn btn-primary" onClick={sendWithWallet} disabled={send.kind === 'wallet' || send.kind === 'pending' || send.kind === 'confirmed'}>
                      <Icon name="wallet" />
                      {send.kind === 'wallet' ? 'Confirm in your wallet…' : send.kind === 'pending' ? 'Waiting for the block…' : `Send with ${wallet.selected?.info.name ?? 'wallet'}`}
                    </button>
                    <span className="text-sm text-[var(--t-muted)]">
                      from <AddressText address={wallet.account} />
                      {call.value > 0n && <> · pays {formatBnb(call.value)} + gas</>}
                    </span>
                  </div>
                  {send.kind === 'pending' && (
                    <p className="text-sm" aria-live="polite">
                      Sent: <TxLink hash={send.hash} />. Waiting for confirmation…
                    </p>
                  )}
                  {send.kind === 'confirmed' && (
                    <Note tone="ok">
                      Confirmed on chain: <TxLink hash={send.hash} />
                      {send.detail && <span className="mt-1 block">{send.detail}</span>}
                    </Note>
                  )}
                  {send.kind === 'error' && (
                    <Note tone="bad">
                      {send.message}
                      {send.hash && (
                        <>
                          {' '}
                          <TxLink hash={send.hash} />
                        </>
                      )}
                    </Note>
                  )}
                </>
              )}
            </div>
          </TabPanel>
        )}
        {way === 'dev' && (
          <TabPanel id="dev" scope={scope} className="pt-4">
            <div className="space-y-4">
              <p className="text-sm text-[var(--t-muted)]">Local anvil accounts are unlocked, so Foundry’s cast can send as them without any key.</p>
              <CopyBlock label="cast" text={castSendCommand(call, from)} />
              {watching}
            </div>
          </TabPanel>
        )}
        <details className="mt-5 text-sm">
          <summary className="cursor-pointer text-[var(--t-muted)] hover:text-[var(--t-fg)]">Call details</summary>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-[var(--t-muted)]">Call</dt>
            <dd className="font-mono">{callName(call)}</dd>
            <dt className="text-[var(--t-muted)]">Contract</dt>
            <dd className="min-w-0 break-all font-mono">{call.to}</dd>
            <dt className="text-[var(--t-muted)]">Value</dt>
            <dd className="font-mono">{call.value.toString()} wei</dd>
            <dt className="text-[var(--t-muted)]">Chain</dt>
            <dd>
              {network.label} ({call.chainId})
            </dd>
            <dt className="text-[var(--t-muted)]">Data</dt>
            <dd className="min-w-0 break-all font-mono text-xs">{call.data}</dd>
          </dl>
        </details>
        {footer}
      </div>
    </div>
  );
}
