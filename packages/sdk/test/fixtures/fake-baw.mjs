#!/usr/bin/env node
// Stand-in for the Binance `baw` CLI in unit tests. Behaviour is driven by FAKE_BAW_MODE.
const args = process.argv.slice(2).filter((a) => a !== '--json');
const mode = process.env.FAKE_BAW_MODE ?? 'happy';
const out = (o) => process.stdout.write(JSON.stringify(o));
const fail = (code, name, message, exit = 1) => { out({ success: false, error: { code, name, message } }); process.exit(exit); };
const cmd = args.slice(0, 2).join(' ');

if (mode === 'garbage') { process.stdout.write('not json at all'); process.exit(1); }
if (cmd === 'wallet status') out({ success: true, data: { status: mode === 'signed-out' ? 'UNCONNECTED' : 'CONNECTED' } });
else if (cmd === 'wallet address') out({ success: true, data: { addresses: [
  { binanceChainId: 'CT_501', chainName: 'Solana', address: '9LwJeD7mwrd9WEZp9f4gRSBiXeq93BJ7k96PUJAe4Yny' },
  { binanceChainId: '56', chainName: 'BSC', address: '0x3300d14b39a2181476987daefa5c8ce181dd4c38' } ] } });
else if (cmd === 'contract-call preview') {
  if (mode === 'devmode-off') fail(351802, 'AGENT_DEV_MODE_EXPIRED', 'Developer mode has expired');
  else if (mode === 'blocked') fail(351803, 'AGENT_DEV_MODE_RISK_BLOCKED', 'High risk transaction');
  else out({ success: true, data: { requestId: 'req-123', echoedArgs: args, parsedTx: {}, simulationResult: { simulationCode: '000000000', balanceChanges: [], allowanceChanges: [], authorityChanges: [] }, risks: { riskDetails: [{ code: 'C1', title: 'New contract', description: 'First interaction', riskType: 'CAUTION' }], addresses: {} }, requireConfirmation: false, expiresAt: 0 } });
}
else if (cmd === 'contract-call execute') out({ success: true, data: { orderId: 'o-1', status: 'BROADCASTED', txHash: '0x' + 'ab'.repeat(32), message: null, echoedArgs: args } });
else if (cmd === 'sign-message preview') {
  if (mode === 'devmode-off') fail(351802, 'AGENT_DEV_MODE_EXPIRED', 'Developer mode has expired');
  else out({ success: true, data: { requestId: 'sig-req-1', echoedArgs: args, parsedMessage: { messageType: 'EIP712', version: 'V4', message: args[args.indexOf('--message') + 1], preCheckCode: '000000000' }, risks: { riskDetails: [], addresses: {} }, requireConfirmation: false, expiresAt: 0 } });
}
else if (cmd === 'sign-message execute' || cmd === 'sign-message result') {
  // Documented baw output shape: signature as hex (r||s, possibly without 0x) + separate signatureRecovery.
  if (mode === 'sign-pending') out({ success: true, data: { orderId: 'so-1', status: 'PENDING_CONFIRMATION', signature: null, signatureRecovery: null, message: 'Confirm in the Binance App' } });
  else out({ success: true, data: { orderId: 'so-1', status: 'COMPLETED', signature: process.env.FAKE_BAW_SIGNATURE ?? '', signatureRecovery: process.env.FAKE_BAW_RECOVERY ?? '00', message: null, echoedArgs: args } });
}
else fail(1, 'UNKNOWN', `fake baw: unhandled ${args.join(' ')}`);
