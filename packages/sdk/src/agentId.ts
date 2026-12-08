import { erc721Abi, getAddress, type Address, type PublicClient } from 'viem';

/**
 * On-chain Agent ID check, identical to what the contracts enforce
 * (`AgentIdGated.isAgentIdHolder`): balanceOf(wallet) > 0 on the registry. Fails closed.
 */
export async function isAgentIdHolder(client: PublicClient, registry: Address, account: Address): Promise<boolean> {
  try {
    const balance = await client.readContract({
      address: registry,
      abi: erc721Abi,
      functionName: 'balanceOf',
      args: [getAddress(account)],
    });
    return balance > 0n;
  } catch {
    return false;
  }
}

/** Checks the registry address really hosts an ERC-721 (guards against misconfiguration). */
export async function describeRegistry(
  client: PublicClient,
  registry: Address,
): Promise<{ hasCode: boolean; name: string | null; isErc721: boolean }> {
  const code = await client.getCode({ address: registry });
  const hasCode = !!code && code !== '0x';
  if (!hasCode) return { hasCode, name: null, isErc721: false };
  const [name, isErc721] = await Promise.all([
    client.readContract({ address: registry, abi: erc721Abi, functionName: 'name' }).catch(() => null),
    client
      .readContract({
        address: registry,
        abi: [
          {
            type: 'function',
            name: 'supportsInterface',
            stateMutability: 'view',
            inputs: [{ name: 'id', type: 'bytes4' }],
            outputs: [{ type: 'bool' }],
          },
        ] as const,
        functionName: 'supportsInterface',
        args: ['0x80ac58cd'],
      })
      .catch(() => false),
  ]);
  return { hasCode, name, isErc721 };
}
