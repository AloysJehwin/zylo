/**
 * Zylo MCP server over stdio. Network: ZYLO_NETWORK = bsc (default) | bsc-testnet | local.
 * RPC overrides: BSC_RPC_URL, BSC_TESTNET_RPC_URL, LOCAL_RPC_URL. Deployments: ZYLO_DEPLOYMENTS_DIR.
 * Reads and call preparation only: it never signs or sends anything.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createZyloMcpServer } from './server.ts';

const server = createZyloMcpServer();
await server.connect(new StdioServerTransport());
// stdout carries JSON-RPC only; diagnostics go to stderr.
console.error(`zylo-mcp ready (network ${process.env.ZYLO_NETWORK ?? 'bsc'})`);
