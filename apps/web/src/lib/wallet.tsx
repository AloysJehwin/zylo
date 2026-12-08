import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createWalletClient, custom, getAddress, numberToHex, type Address, type Hash, type TypedDataDefinition, type WalletClient } from 'viem';
import type { PreparedCall } from './calls.ts';
import { messageFor } from './errors.ts';
import { simulateCall } from './sdk.ts';
import { publicClient } from './chain.ts';
import { network } from './config.ts';

export interface Eip1193Provider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on?(event: string, handler: (...args: never[]) => void): void;
  removeListener?(event: string, handler: (...args: never[]) => void): void;
}

export interface WalletInfo {
  uuid: string;
  name: string;
  icon: string;
  rdns: string;
}

export interface WalletOption {
  info: WalletInfo;
  provider: Eip1193Provider;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
  interface WindowEventMap {
    'eip6963:announceProvider': CustomEvent<WalletOption>;
  }
}

interface WalletState {
  options: WalletOption[];
  selected: WalletOption | null;
  account: Address | null;
  chainId: number | null;
  connecting: boolean;
  error: string | null;
  connect(option?: WalletOption): Promise<Address | null>;
  disconnect(): void;
}

const WalletContext = createContext<WalletState | null>(null);
const STORAGE_KEY = 'zylo:wallet-rdns';

function legacyOption(): WalletOption | null {
  if (typeof window === 'undefined' || !window.ethereum) return null;
  return {
    info: { uuid: 'injected', name: 'Browser wallet', icon: '', rdns: 'injected' },
    provider: window.ethereum,
  };
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<WalletOption[]>([]);
  const [selected, setSelected] = useState<WalletOption | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restored = useRef(false);

  // EIP-6963 discovery (MetaMask, Binance Web3 Wallet, Rabby…), with window.ethereum as fallback.
  useEffect(() => {
    const found = new Map<string, WalletOption>();
    const onAnnounce = (event: CustomEvent<WalletOption>) => {
      if (!event.detail?.info?.uuid) return;
      found.set(event.detail.info.uuid, event.detail);
      setOptions([...found.values()]);
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    const timer = window.setTimeout(() => {
      if (found.size === 0) {
        const legacy = legacyOption();
        if (legacy) setOptions([legacy]);
      }
    }, 400);
    return () => {
      window.removeEventListener('eip6963:announceProvider', onAnnounce);
      window.clearTimeout(timer);
    };
  }, []);

  // Silent reconnect (eth_accounts never prompts) to the wallet used last time.
  useEffect(() => {
    if (restored.current || options.length === 0) return;
    const rdns = localStorage.getItem(STORAGE_KEY);
    if (!rdns) return;
    const option = options.find((o) => o.info.rdns === rdns);
    if (!option) return;
    restored.current = true;
    option.provider
      .request({ method: 'eth_accounts' })
      .then(async (accounts) => {
        const list = accounts as string[];
        if (!list?.[0]) return;
        setSelected(option);
        setAccount(getAddress(list[0]));
        const id = (await option.provider.request({ method: 'eth_chainId' })) as string;
        setChainId(Number(id));
      })
      .catch(() => undefined);
  }, [options]);

  // Track account / chain changes of the selected wallet.
  useEffect(() => {
    const p = selected?.provider;
    if (!p?.on) return;
    const onAccounts = (accounts: string[]) => setAccount(accounts[0] ? getAddress(accounts[0]) : null);
    const onChain = (id: string) => setChainId(Number(id));
    p.on('accountsChanged', onAccounts as (...args: never[]) => void);
    p.on('chainChanged', onChain as (...args: never[]) => void);
    return () => {
      p.removeListener?.('accountsChanged', onAccounts as (...args: never[]) => void);
      p.removeListener?.('chainChanged', onChain as (...args: never[]) => void);
    };
  }, [selected]);

  const connect = useCallback(
    async (option?: WalletOption) => {
      const target = option ?? options[0] ?? legacyOption();
      if (!target) {
        setError('No browser wallet found. Install MetaMask or the Binance Web3 Wallet extension, or use the Agentic Wallet options.');
        return null;
      }
      setConnecting(true);
      setError(null);
      try {
        const accounts = (await target.provider.request({ method: 'eth_requestAccounts' })) as string[];
        const first = accounts?.[0];
        if (!first) throw new Error('The wallet returned no account.');
        const addr = getAddress(first);
        setSelected(target);
        setAccount(addr);
        setChainId(Number((await target.provider.request({ method: 'eth_chainId' })) as string));
        localStorage.setItem(STORAGE_KEY, target.info.rdns);
        return addr;
      } catch (e) {
        const code = (e as { code?: number }).code;
        setError(code === 4001 ? 'Connection request declined.' : e instanceof Error ? e.message : String(e));
        return null;
      } finally {
        setConnecting(false);
      }
    },
    [options],
  );

  const disconnect = useCallback(() => {
    setSelected(null);
    setAccount(null);
    setChainId(null);
    localStorage.removeItem(STORAGE_KEY);
    // Ask the wallet to drop the permission where supported (MetaMask); ignore otherwise.
    selected?.provider.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }).catch(() => undefined);
  }, [selected]);

  const value = useMemo<WalletState>(
    () => ({ options, selected, account, chainId, connecting, error, connect, disconnect }),
    [options, selected, account, chainId, connecting, error, connect, disconnect],
  );
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error('useWallet outside WalletProvider');
  return ctx;
}

// ------------------------------------------------------------------ actions

export async function ensureChain(provider: Eip1193Provider): Promise<void> {
  const current = Number((await provider.request({ method: 'eth_chainId' })) as string);
  if (current === network.chainId) return;
  const chainIdHex = numberToHex(network.chainId);
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: chainIdHex }] });
  } catch (e) {
    const code = (e as { code?: number; data?: { originalError?: { code?: number } } }).code;
    const inner = (e as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
    if (code !== 4902 && inner !== 4902) throw e;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: chainIdHex,
          chainName: network.label,
          nativeCurrency: network.chain.nativeCurrency,
          rpcUrls: [network.rpcUrl],
          blockExplorerUrls: network.explorer ? [network.explorer] : undefined,
        },
      ],
    });
  }
}

export function walletClientFor(provider: Eip1193Provider, account: Address): WalletClient {
  return createWalletClient({ account, chain: network.chain, transport: custom(provider) });
}

/** Thrown when the pre-send simulation rejects the call (decoded Zylo error). */
export class SimulationError extends Error {
  constructor(
    message: string,
    readonly errorName: string,
  ) {
    super(message);
  }
}

/** Switch chain, simulate as the sender, then ask the wallet to send. Throws decoded errors. */
export async function sendPreparedCall(provider: Eip1193Provider, account: Address, call: PreparedCall): Promise<Hash> {
  await ensureChain(provider);
  const sim = await simulateCall(publicClient, call, account);
  if (!sim.ok && sim.error) throw new SimulationError(messageFor(sim.error.name, sim.error.args, sim.error.message), sim.error.name);
  const wallet = walletClientFor(provider, account);
  return wallet.sendTransaction({ account, chain: network.chain, to: call.to, data: call.data, value: call.value });
}

/** eth_signTypedData_v4 through the selected wallet (sign-in only; never a transaction). */
export async function signTypedDataWith(provider: Eip1193Provider, account: Address, typedData: TypedDataDefinition): Promise<`0x${string}`> {
  const wallet = walletClientFor(provider, account);
  return wallet.signTypedData({ ...(typedData as Parameters<WalletClient['signTypedData']>[0]), account });
}
