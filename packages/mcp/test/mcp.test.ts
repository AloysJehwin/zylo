/**
 * Stdio smoke test: spawns the real server, lists tools, and checks that untrusted / malformed
 * inputs come back as tool errors (never crashes, never a signing or sending tool).
 * No chain needed: the RPC URL points at a closed port and only pre-network failures are exercised.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const EXPECTED_TOOLS = [
  'getOrganizerStatus',
  'listEvents',
  'getEvent',
  'getAvailability',
  'getBookingAllowance',
  'planBooking',
  'list_payment_options',
  'prepareBookTicket',
  'getBookingReceipt',
  'listTickets',
  'prepareReturnTicket',
  'prepareJoinWaitlist',
  'getWaitlistStatus',
  'prepareCheckIn',
  'verifyTicket',
  'prepareRedeemTicket',
  'prepareCreateEvent',
  'getRoom',
  'listRooms',
  'prepareOpenRoom',
  'prepareJoinRoom',
  'prepareLeaveRoom',
  'prepareDissolveRoom',
  'prepareClaimRoomRefund',
  'prepareLinkDevice',
  'prepareUnlinkDevice',
];

let dir: string;
let client: Client;

function text(res: unknown): string {
  const c = (res as { content?: { type: string; text?: string }[] }).content ?? [];
  return c.map((x) => x.text ?? '').join('\n');
}

/** zod failures may surface as a JSON-RPC error or as an isError tool result depending on SDK version. */
async function callExpectingError(name: string, args: Record<string, unknown>): Promise<string> {
  try {
    const res = await client.callTool({ name, arguments: args });
    expect(res.isError).toBe(true);
    return text(res);
  } catch (e) {
    return (e as Error).message;
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'zylo-mcp-'));
  writeFileSync(
    join(dir, '31337.json'),
    JSON.stringify({
      chainId: 31337,
      deployer: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      admin: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      mockAgentIdRegistry: true,
      agentIdRegistry: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
      operatorRegistry: '0x5FC8d32690cc91D4c39d9d3abcBD16989F875707',
      agentIdProbe: '0x0165878A594ca255338adfa4d48449f69242Eb8F',
      booking: '0xa513E6E4b8f2a923D98304ec87F64353C4D5C853',
      deployedAtBlock: 0,
    }),
  );
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  Object.assign(env, { ZYLO_NETWORK: 'local', LOCAL_RPC_URL: 'http://127.0.0.1:1', ZYLO_DEPLOYMENTS_DIR: dir });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', join(ROOT, 'packages/mcp/src/index.ts')],
    cwd: ROOT,
    env,
    stderr: 'ignore',
  });
  client = new Client({ name: 'zylo-mcp-test', version: '0.0.0' });
  await client.connect(transport);
}, 30_000);

afterAll(async () => {
  await client?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('zylo MCP server (stdio)', () => {
  it('advertises exactly the booking tools, all read/prepare-only', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.annotations?.destructiveHint).toBe(false);
      expect(t.description?.length).toBeGreaterThan(20);
      // nothing that signs, sends or executes
      expect(t.name).not.toMatch(/^(send|execute|sign)/i);
    }
    const prepare = tools.filter((t) => t.name.startsWith('prepare'));
    expect(prepare).toHaveLength(13);
  });

  it('publishes safety instructions', () => {
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toMatch(/NEVER sign or send/);
    expect(instructions).toMatch(/explicit "yes"/);
    expect(instructions).toMatch(/untrusted/);
    expect(instructions).toMatch(/payWith/);
    expect(instructions).toMatch(/exact-amount approve/);
  });

  it('offers payWith on the paying tools and validates it', async () => {
    const { tools } = await client.listTools();
    for (const name of ['prepareBookTicket', 'prepareOpenRoom', 'prepareJoinRoom']) {
      const t = tools.find((x) => x.name === name);
      expect(Object.keys(t?.inputSchema.properties ?? {})).toContain('payWith');
    }
    const create = tools.find((x) => x.name === 'prepareCreateEvent');
    expect(Object.keys(create?.inputSchema.properties ?? {})).toContain('currency');
    const wallet = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
    expect(await callExpectingError('prepareBookTicket', { eventId: 1, wallet, payWith: 'USDT; rm -rf /' })).toMatch(/symbol|address|invalid/i);
    expect(await callExpectingError('list_payment_options', { eventId: 1, use: 'swap' })).toMatch(/invalid|expected/i);
  });

  it('rejects a malformed check-in proof as a tool error', async () => {
    const res = await client.callTool({ name: 'verifyTicket', arguments: { proof: 'zylo-checkin:{"v":2,"garbage":true}' } });
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/^Error: /);
    const key = await client.callTool({ name: 'verifyTicket', arguments: { proof: 'zylo-keycheckin:{"v":1,"c":"x"}' } });
    expect(key.isError).toBe(true);
    expect(text(key)).toMatch(/^Error: /);
  });

  it('rejects malformed room and phone-link inputs', async () => {
    expect(await callExpectingError('prepareOpenRoom', { eventId: 1, wallet: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', friends: [] })).toMatch(/at least|too small|invalid|>=1/i);
    expect(await callExpectingError('prepareLinkDevice', { wallet: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', phoneKey: 'alice.bnb' })).toMatch(/address/i);
    expect(await callExpectingError('prepareLinkDevice', { wallet: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', phoneKey: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', days: 365 })).toMatch(/less than|too big|invalid|<=90/i);
    const res = await client.callTool({ name: 'getRoom', arguments: { roomId: 'zylo://room/abc' } });
    expect(res.isError).toBe(true);
  });

  it('validates untrusted inputs with zod', async () => {
    expect(await callExpectingError('getBookingAllowance', { eventId: '1', wallet: 'not-an-address' })).toMatch(/address/i);
    expect(await callExpectingError('getEvent', { eventId: '-1' })).toMatch(/positive integer|invalid/i);
    expect(await callExpectingError('prepareBookTicket', { eventId: 1, wallet: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', channel: 'bad label with spaces' })).toMatch(
      /letters, digits|invalid/i,
    );
    expect(await callExpectingError('getBookingReceipt', { txHash: '0x1234' })).toMatch(/transaction hash|invalid/i);
    expect(await callExpectingError('planBooking', { request: '   ' })).toMatch(/too small|at least|invalid|>=1/i);
    expect(await callExpectingError('planBooking', { request: 'my tickets', wallet: 'alice.bnb' })).toMatch(/address/i);
  });

  it('reports RPC failures as tool errors instead of crashing', async () => {
    const res = await client.callTool({ name: 'getAvailability', arguments: { eventId: 1 } });
    expect(res.isError).toBe(true);
    // the server is still alive afterwards
    const { tools } = await client.listTools();
    expect(tools.length).toBe(EXPECTED_TOOLS.length);
  });
});
