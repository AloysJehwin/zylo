/**
 * Local end-to-end check of the Zylo core, with no real wallet and no real money:
 *   1. starts anvil, deploys DeployCore (mock Agent ID registry, holders = anvil accounts #1-#4)
 *   2. sends the SDK-prepared probe() call from a holder (what `baw contract-call` would send)
 *   3. proves an ordinary wallet is rejected
 *   4. signs an ActionIntent, reshapes the signature the way `baw sign-message` returns it
 *      (r||s + separate recovery byte), normalizes it with the SDK, checks the SDK digest equals
 *      the contract's, and has a third party (scanner) submit it; then proves replay fails.
 *   5. booking: organizer approval → event (3 seats, cap 2, paid in BNB) → one holder books via
 *      two storefronts, a third booking via Claude is rejected (cap), an ordinary wallet is
 *      rejected → sold out → waitlist → return → offer claimed → offer expiry → scanner role →
 *      signed check-in through the SDK QR codec → replay rejected → on-chain presentation
 *      fallback → withdrawal locked until settlement (settlesAt), then allowed.
 *   6. waitlist skips: a queued wallet that lost its Agent ID is dropped (Queued → None, shown as
 *      "no longer on the waitlist") and the seat goes to the next wallet; effective return
 *      deadline = min(returnDeadline, startsAt - 1); eventTickets "fetch all" (limit = max uint).
 *   7. v0.3 (e2e-v03.ts): settlement (blocked before settlesAt, allowed at it, the 24 h floor),
 *      rooms (fill with the cap counting the pending seat; leave + rejoin; expiry → dissolve →
 *      both members refunded), phone check-in key (link → key check-in redeemed → replay
 *      rejected; a revoked key rejected) and the console sign-in round trip.
 * Every booking transaction is SDK-prepared calldata, pre-flighted with the SDK first.
 * Run: pnpm e2e:local
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWalletClient, http, parseEther, parseSignature, type Hex } from 'viem';
import {
  actionIntentDigest,
  actionIntentTypedData,
  agentIdProbeAbi,
  bawSignMessageArg,
  bookingDomain,
  bookingTarget,
  buildActionIntent,
  buildCheckInIntent,
  chainNow,
  checkInDigest,
  checkInTypedData,
  decodeChallenge,
  decodeCheckInProof,
  describeZyloEvents,
  detailsDataURI,
  encodeCheckInProof,
  eventTicketIds,
  getAvailability,
  getBookingAllowance,
  getChannelStats,
  getEvent,
  getNetwork,
  getOrganizerStatus,
  getWaitlistStatus,
  getWithdrawable,
  getZyloReceipt,
  isAgentIdHolder,
  isScanner,
  mockAgentIdRegistryAbi,
  listEvents,
  listTickets,
  newChallenge,
  normalizeAndVerify,
  prepareApproveOrganizer,
  prepareBook,
  prepareCreateEvent,
  prepareExpireOffer,
  prepareGrantScanner,
  prepareJoinWaitlist,
  preparePresentTicket,
  prepareProbe,
  prepareProbeIntentSubmission,
  prepareRedeemFromProof,
  prepareRedeemPresented,
  prepareReturn,
  prepareWithdraw,
  probeDomain,
  proofFromSignedIntent,
  publicClientFor,
  randomChallenge,
  requireBookingDeployment,
  simulateBook,
  simulateCall,
  validateEventParams,
  verifyCheckInProof,
  WAITLIST_DROPPED_NOTE,
  waitForZyloReceipt,
  waitlistTransition,
  zyloBookingAbi,
  type BookingEvent,
} from '../src/index.ts';
import {
  check,
  DEPLOYER_PK,
  HOLDER,
  HOLDER_B,
  HOLDER_C,
  HOLDER_D,
  makeHarness,
  MOCK_HOLDERS,
  ok,
  ORDINARY,
  ORGANIZER,
  RPC,
  SCANNER,
  steps,
} from './e2e-harness.ts';
import { v03Scenario } from './e2e-v03.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const PORT = new URL(RPC).port;
const DEPLOYMENTS_DIR = join(root, 'contracts/deployments/e2e');

async function main() {
  process.env.LOCAL_RPC_URL = RPC;
  process.env.ZYLO_DEPLOYMENTS_DIR = DEPLOYMENTS_DIR;
  rmSync(join(DEPLOYMENTS_DIR, '31337.json'), { force: true });
  mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
  const anvil = spawn('anvil', ['--port', String(PORT), '--silent'], { stdio: 'ignore' });
  try {
    const cfg = getNetwork('local');
    const client = publicClientFor(cfg);
    for (let i = 0; i < 50; i++) {
      try {
        await client.getChainId();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    const forgeEnv: NodeJS.ProcessEnv = {
      ...process.env,
      MOCK_HOLDERS: MOCK_HOLDERS.map((a) => a.address).join(','),
      ZYLO_DEPLOYMENTS_DIR: DEPLOYMENTS_DIR,
      FOUNDRY_OUT: 'contracts/out-e2e',
      FOUNDRY_CACHE_PATH: 'contracts/cache-e2e',
    };
    delete forgeEnv.ZYLO_ADMIN;
    delete forgeEnv.AGENT_ID_REGISTRY;
    delete forgeEnv.PAYMENT_TOKENS;
    execFileSync(
      'forge',
      ['script', 'contracts/script/DeployCore.s.sol', '--rpc-url', RPC, '--broadcast', '--private-key', DEPLOYER_PK, '--silent'],
      { cwd: root, env: forgeEnv, stdio: 'inherit' },
    );
    const d = requireBookingDeployment(cfg.chain.id);
    check(d.mockAgentIdRegistry, `core deployed (probe ${d.agentIdProbe}, mock registry ${d.agentIdRegistry})`);

    check(await isAgentIdHolder(client, d.agentIdRegistry, HOLDER.address), 'holder has a (mock) Agent ID');
    check(!(await isAgentIdHolder(client, d.agentIdRegistry, ORDINARY.address)), 'ordinary wallet has none');

    // --- contract-call path ---------------------------------------------------------------
    const call = prepareProbe(cfg, d, 'e2e-local');
    const holderWallet = createWalletClient({ account: HOLDER, chain: cfg.chain, transport: http(RPC) });
    const hash = await holderWallet.sendTransaction({ to: call.to, data: call.data, value: call.value });
    const receipt = await waitForZyloReceipt(client, hash);
    const probed = receipt.events.find((e) => e.eventName === 'Probed');
    check(receipt.status === 'success' && probed, 'holder probe() confirmed with a Probed event');
    check(probed.args.holder === HOLDER.address && probed.args.txOrigin === HOLDER.address, 'msg.sender == tx.origin == holder (direct call, no relayer)');

    const rejected = await client
      .call({ account: ORDINARY.address, to: call.to, data: call.data })
      .then(() => false)
      .catch((e: Error) => /NotAgentIdHolder|0x/.test(String(e.message)));
    check(rejected, 'ordinary wallet probe() reverts (NotAgentIdHolder)');

    // --- EIP-712 path -----------------------------------------------------------------------
    const domain = probeDomain(cfg.chain.id, d.agentIdProbe);
    const intent = buildActionIntent({ signer: HOLDER.address, action: 'PROBE', scope: 'event:e2e', payload: 'ticket:42', ttlSeconds: 600 });
    const onchainDigest = await client.readContract({ address: d.agentIdProbe, abi: agentIdProbeAbi, functionName: 'hashActionIntent', args: [intent] });
    check(onchainDigest === actionIntentDigest(domain, intent), 'SDK EIP-712 digest == contract digest');
    JSON.parse(bawSignMessageArg(domain, intent)); // the exact --message payload baw would get

    const sig = await HOLDER.signTypedData(actionIntentTypedData(domain, intent));
    const { r, s, yParity } = parseSignature(sig);
    const bawStyle = { signature: `${r.slice(2)}${s.slice(2)}`, signatureRecovery: `0${yParity}` };
    const { signature } = await normalizeAndVerify(domain, intent, bawStyle);
    ok('baw-style signature (r||s + recovery) normalized and recovers to holder');

    const [valid] = await client.readContract({ address: d.agentIdProbe, abi: agentIdProbeAbi, functionName: 'verifyActionIntent', args: [intent, signature] });
    check(valid, 'contract verifyActionIntent() view accepts it');

    const submit = prepareProbeIntentSubmission(cfg, d, intent, signature);
    const scannerWallet = createWalletClient({ account: SCANNER, chain: cfg.chain, transport: http(RPC) });
    const r2 = await waitForZyloReceipt(client, await scannerWallet.sendTransaction({ to: submit.to, data: submit.data }));
    const ip = r2.events.find((e) => e.eventName === 'IntentProbed');
    check(r2.status === 'success' && ip?.args.signer === HOLDER.address && ip.args.submitter === SCANNER.address, 'scanner submitted the holder-signed intent');

    const replay = await client
      .call({ account: SCANNER.address, to: submit.to, data: submit.data as Hex })
      .then(() => false)
      .catch(() => true);
    check(replay, 'replaying the same signed intent reverts');
    const probeChecks = steps();

    await bookingScenario(cfg, d, client);
    const bookingChecks = steps() - probeChecks;

    await v03Scenario(cfg, d, client);
    const v03Checks = steps() - probeChecks - bookingChecks;

    console.log(`\nAll ${steps()} end-to-end checks passed (${probeChecks} probe + ${bookingChecks} booking + ${v03Checks} v0.3).`);
  } finally {
    anvil.kill();
  }
}

async function bookingScenario(
  cfg: ReturnType<typeof getNetwork>,
  d: ReturnType<typeof requireBookingDeployment>,
  client: ReturnType<typeof publicClientFor>,
) {
  console.log('\n  Booking');
  const t = bookingTarget(cfg, d);
  const { send, rejectedWith, travel, walletOf } = makeHarness(cfg, client);
  const ev = (): Promise<BookingEvent> => getEvent(client, t.booking, eventId);

  // organizer approval ------------------------------------------------------------------------
  check(!(await simulateCall(client, prepareApproveOrganizer(t, HOLDER.address, 'x'), HOLDER.address)).ok, 'only the registry owner can approve organizers');
  await send(ORGANIZER, prepareApproveOrganizer(t, ORGANIZER.address, 'e2e organizer approval (local)'));
  const status = await getOrganizerStatus(client, t.operatorRegistry, ORGANIZER.address);
  check(status.active && status.approvedAt !== null, `organizer ${ORGANIZER.address} approved in the OperatorRegistry`);

  // event -----------------------------------------------------------------------------------------
  const now = await chainNow(client);
  const PRICE = parseEther('0.01');
  const details = detailsDataURI({ venue: 'E2E Hall, Bengaluru', description: '3 seats, 2 per Agent ID, 5% return fee' });
  const params = {
    name: 'E2E Indie Night',
    detailsURI: details.uri,
    detailsHash: details.hash,
    price: PRICE,
    capacity: 3,
    perWalletCap: 2,
    returnFeeBps: 500,
    salesStart: now,
    salesEnd: now + 86_400,
    returnDeadline: now + 86_400,
    startsAt: now + 2 * 86_400,
    offerWindow: 300,
  };
  check(validateEventParams(params, now).length === 0 && validateEventParams({ ...params, perWalletCap: 0 }, now).length === 1, 'SDK validates event params like the contract');
  const created = (await send(ORGANIZER, prepareCreateEvent(t, params))).events.find((e) => e.eventName === 'EventCreated');
  const eventId = created?.args.eventId as bigint;
  let e = await ev();
  check(
    e.capacity === 3 && e.perWalletCap === 2 && e.price === PRICE && e.saleState === 'on-sale' && e.details.hashMatches === true && e.details.json?.venue === 'E2E Hall, Bengaluru',
    `event #${eventId} "${e.name}" created: 3 seats, cap 2, ${e.priceFormatted}, details JSON verified against detailsHash`,
  );
  check((await listEvents(client, t.booking)).some((x) => x.eventId === eventId), 'listEvents finds it');

  // two storefronts, one identity ------------------------------------------------------------------
  const a1 = await simulateBook(client, t, { from: HOLDER.address, event: e, quantity: 1, channel: 'storefront-a' });
  check(a1.ok && a1.call.value === PRICE && a1.firstTicketId === 1n, `preflight ok via storefront-a, exact msg.value ${a1.call.value} wei, would mint ticket #${a1.firstTicketId}`);
  const rcA1 = await send(HOLDER, a1.call);
  const booked1 = rcA1.events.find((x) => x.eventName === 'TicketsBooked');
  check(booked1?.args.buyer === HOLDER.address && booked1.args.paid === PRICE, `holder booked 1 via storefront-a — ${describeZyloEvents(rcA1.events)[0]}`);
  const ticketA1 = booked1.args.firstTicketId as bigint;
  const rcA2 = await send(HOLDER, prepareBook(t, { event: e, quantity: 1, channel: 'storefront-b' }));
  const ticketA2 = rcA2.events.find((x) => x.eventName === 'TicketsBooked')?.args.firstTicketId as bigint;
  const stats = await getChannelStats(client, t.booking, eventId);
  const by = (l: string) => stats.find((x) => x.label === l)?.bookings;
  check(by('storefront-a') === 1 && by('storefront-b') === 1, 'same holder booked 1 more via storefront-b (channel stats: storefront-a 1, storefront-b 1)');
  const allowance = await getBookingAllowance(client, t.booking, eventId, HOLDER.address);
  check(allowance.held === 2 && allowance.remaining === 0, 'allowance shows 2 held, 0 remaining');

  const third = prepareBook(t, { event: e, quantity: 1, channel: 'claude' });
  const capMsg = await rejectedWith(HOLDER.address, third, 'WalletCapExceeded');
  check(capMsg, `third booking via channel "claude" rejected in preflight: ${capMsg}`);
  const forced = await walletOf(HOLDER).sendTransaction({ account: HOLDER, chain: cfg.chain, to: third.to, data: third.data, value: third.value, gas: 500_000n });
  check((await waitForZyloReceipt(client, forced)).status === 'reverted', 'the same booking sent anyway (no preflight) is reverted on-chain');

  const ordMsg = await rejectedWith(ORDINARY.address, prepareBook(t, { event: e, quantity: 1, channel: 'storefront-a' }), 'NotAgentIdHolder');
  check(ordMsg, `ordinary wallet (no Agent ID) rejected: ${ordMsg}`);

  // sell out + waitlist ------------------------------------------------------------------------------
  const rcB = await send(HOLDER_B, prepareBook(t, { event: e, quantity: 1, channel: 'cli' }));
  const ticketB = rcB.events.find((x) => x.eventName === 'TicketsBooked')?.args.firstTicketId as bigint;
  e = await ev();
  check(e.available === 0 && e.saleState === 'sold-out', 'second holder books the last seat via cli: sold out');
  const soldMsg = await rejectedWith(HOLDER_C.address, prepareBook(t, { event: e, quantity: 1, channel: 'storefront-a' }), 'SoldOut');
  check(soldMsg, `third holder rejected: ${soldMsg}`);
  await send(HOLDER_C, prepareJoinWaitlist(t, eventId, e.name));
  await send(HOLDER_D, prepareJoinWaitlist(t, eventId, e.name));
  const wC = await getWaitlistStatus(client, t.booking, eventId, HOLDER_C.address);
  const wD = await getWaitlistStatus(client, t.booking, eventId, HOLDER_D.address);
  check(wC.state === 'Queued' && wC.position === 1 && wD.position === 2 && wD.waitlistLength === 2, 'two holders join the waitlist (positions 1 and 2)');
  check(await rejectedWith(HOLDER_C.address, prepareJoinWaitlist(t, eventId), 'AlreadyOnWaitlist'), 'joining twice is rejected (AlreadyOnWaitlist)');

  // return → offer → claim ----------------------------------------------------------------------------
  const rcRet = await send(HOLDER, prepareReturn(t, ticketA1, { refund: '0.0095 BNB' }));
  const returned = rcRet.events.find((x) => x.eventName === 'TicketReturned');
  const offered = rcRet.events.find((x) => x.eventName === 'SeatOffered');
  check(returned?.args.refund === (PRICE * 95n) / 100n && offered?.args.wallet === HOLDER_C.address, `holder returns ticket #${ticketA1}: refund 0.0095 BNB (5% fee), seat offered to waitlist #1`);
  const avail = await getAvailability(client, t.booking, eventId);
  const wC2 = await getWaitlistStatus(client, t.booking, eventId, HOLDER_C.address);
  check(avail.available === 0 && avail.reservedOffers === 1 && wC2.state === 'Offered' && wC2.offerLive, 'the seat is reserved for the offered wallet only');
  check(await rejectedWith(HOLDER_D.address, prepareBook(t, { event: e, quantity: 1, channel: 'web' }), 'SoldOut'), 'nobody else can take the reserved seat');
  const rcClaim = await send(HOLDER_C, prepareBook(t, { event: e, quantity: 1, channel: 'claude' }));
  const claim = rcClaim.events.find((x) => x.eventName === 'TicketsBooked');
  check(claim?.args.viaWaitlistOffer === true, `waitlisted holder claims the offer via book() at the original price — ${describeZyloEvents(rcClaim.events)[0]}`);
  const ticketC = claim.args.firstTicketId as bigint;

  // expired offer -------------------------------------------------------------------------------------
  const rcRetB = await send(HOLDER_B, prepareReturn(t, ticketB));
  check(rcRetB.events.some((x) => x.eventName === 'SeatOffered' && x.args.wallet === HOLDER_D.address), 'another return offers the seat to waitlist #2');
  check(await rejectedWith(ORDINARY.address, prepareExpireOffer(t, eventId, HOLDER_D.address), 'OfferNotExpired'), 'the offer cannot be expired early');
  await travel(301);
  const wD2 = await getWaitlistStatus(client, t.booking, eventId, HOLDER_D.address);
  check(wD2.state === 'Offered' && !wD2.offerLive, 'after evm_increaseTime(301) the 5-minute offer is no longer live');
  check(await rejectedWith(HOLDER_D.address, prepareBook(t, { event: e, quantity: 1, channel: 'web' }), 'SoldOut'), 'an expired offer cannot be claimed');
  const rcExp = await send(ORDINARY, prepareExpireOffer(t, eventId, HOLDER_D.address));
  check(
    rcExp.events.some((x) => x.eventName === 'OfferLapsed' && x.args.declined === false) && rcExp.events.some((x) => x.eventName === 'SeatReleased'),
    'anyone (even a non-holder) moves the expired offer on: queue empty, seat released',
  );
  check((await getAvailability(client, t.booking, eventId)).available === 1, 'released seat is bookable by everyone');
  const rcD = await send(HOLDER_D, prepareBook(t, { event: e, quantity: 1, channel: 'mcp' }));
  const ticketD = rcD.events.find((x) => x.eventName === 'TicketsBooked')?.args.firstTicketId as bigint;
  ok(`holder #4 books the released seat via mcp (ticket #${ticketD})`);

  // scanner ----------------------------------------------------------------------------------------------
  await send(ORGANIZER, prepareGrantScanner(t, eventId, SCANNER.address));
  check(
    (await isScanner(client, t.booking, eventId, SCANNER.address)) && !(await isScanner(client, t.booking, eventId, ORDINARY.address)),
    'organizer grants the SCANNER role for this event to the venue wallet',
  );

  // signed check-in through the QR codec --------------------------------------------------------------
  const chainId = cfg.chain.id;
  const scannerChallenge = newChallenge({ chainId, booking: t.booking, eventId, nowSeconds: await chainNow(client) });
  const seen = decodeChallenge(scannerChallenge.text); // holder's phone scans the scanner QR
  const nowCi = await chainNow(client);
  const ciIntent = buildCheckInIntent({
    signer: HOLDER.address,
    eventId: seen.eventId,
    ticketId: ticketA2,
    challenge: seen.challenge,
    notAfter: seen.expiresAt,
    nowSeconds: nowCi,
  });
  const ciDomain = bookingDomain(chainId, t.booking);
  const contractDigest = await client.readContract({ address: t.booking, abi: zyloBookingAbi, functionName: 'hashActionIntent', args: [ciIntent] });
  check(contractDigest === checkInDigest(ciDomain, ciIntent), 'SDK CHECK_IN digest == ZyloBooking.hashActionIntent');
  const rawSig = await HOLDER.signTypedData(checkInTypedData(ciDomain, ciIntent));
  const ps = parseSignature(rawSig);
  const bawCheckIn = { signature: `${ps.r.slice(2)}${ps.s.slice(2)}`, signatureRecovery: `0${ps.yParity}` };
  const { signature: ciSig } = await normalizeAndVerify(ciDomain, ciIntent, bawCheckIn);
  const proofText = encodeCheckInProof(
    proofFromSignedIntent({ chainId, booking: t.booking, eventId, ticketId: ticketA2, challenge: seen.challenge, intent: ciIntent, signature: ciSig }),
  );
  check(proofText.startsWith('zylo-checkin:{"v":1,'), `holder signs CHECK_IN (baw-style r||s+recovery normalized) → ${proofText.length}-char zylo-checkin: proof`);

  const proof = decodeCheckInProof(proofText); // scanner scans the holder QR
  const verified = await verifyCheckInProof(client, proofText, { booking: t.booking, challenge: scannerChallenge.challenge.challenge, scanner: SCANNER.address, target: t });
  check(verified.ok, `scanner verifies the proof read-only (${verified.checks.length} checks: ${verified.checks.map((c) => c.id).join(', ')})`);
  const wrongScanner = await verifyCheckInProof(client, proofText, { booking: t.booking, scanner: ORDINARY.address, target: t });
  check(!wrongScanner.ok && wrongScanner.checks.find((c) => c.id === 'simulated-redeem')?.detail.startsWith('NotScanner'), 'an unauthorized wallet cannot redeem it (NotScanner)');
  const otherChallenge = await verifyCheckInProof(client, proofText, { booking: t.booking, challenge: randomChallenge() });
  check(!otherChallenge.ok, 'a proof answering a different challenge is refused by the verifier');
  const rcRedeem = await send(SCANNER, prepareRedeemFromProof(t, proof));
  const redeemed = rcRedeem.events.find((x) => x.eventName === 'TicketRedeemed');
  check(redeemed?.args.method === 1 && redeemed.args.holder === HOLDER.address, `scanner redeems it — ${describeZyloEvents(rcRedeem.events).find((l) => l.startsWith('Ticket #'))}`);
  const replayed = await verifyCheckInProof(client, proof, { booking: t.booking, scanner: SCANNER.address, target: t });
  const replayMsg = await rejectedWith(SCANNER.address, prepareRedeemFromProof(t, proof), 'TicketNotActive');
  check(!replayed.ok && replayMsg, `replaying the same proof is rejected: ${replayMsg}`);

  // on-chain presentation fallback ----------------------------------------------------------------------
  const ch2 = randomChallenge();
  await send(HOLDER_C, preparePresentTicket(t, ticketC, ch2));
  check(await rejectedWith(SCANNER.address, prepareRedeemPresented(t, ticketC, randomChallenge()), 'NoValidPresentation'), 'fallback: a presentation with another challenge is refused');
  const rcPres = await send(SCANNER, prepareRedeemPresented(t, ticketC, ch2));
  check(rcPres.events.some((x) => x.eventName === 'TicketRedeemed' && x.args.method === 2), `fallback: holder presents ticket #${ticketC} on-chain, scanner redeems it (OnChainPresentation)`);
  const mine = await listTickets(client, t.booking, HOLDER_C.address);
  check(mine[0]?.status === 'Redeemed' && mine[0].eventName === 'E2E Indie Night', 'listTickets shows it as Redeemed');

  // proceeds ---------------------------------------------------------------------------------------------
  check((await getWithdrawable(client, t.booking, eventId)) === 0n, 'nothing withdrawable before settlement (settlesAt)');
  const lockedMsg = await rejectedWith(ORGANIZER.address, prepareWithdraw(t, eventId), 'NothingToWithdraw');
  check(lockedMsg, `withdraw blocked: ${lockedMsg}`);
  await travel(2 * 86_400);
  check(await rejectedWith(HOLDER_D.address, prepareReturn(t, ticketD), 'ReturnWindowClosed'), 'returns are closed once the event has started');
  const expected = PRICE * 3n + (PRICE * 5n * 2n) / 100n; // 3 seats sold + two 5% return fees
  check((await getWithdrawable(client, t.booking, eventId)) === expected, 'after time travel past settlesAt the escrow unlocks (3 seats + 2 return fees = 0.031 BNB)');
  const rcW = await send(ORGANIZER, prepareWithdraw(t, eventId));
  check(rcW.events.some((x) => x.eventName === 'ProceedsWithdrawn' && x.args.amount === expected), `organizer withdraws — ${describeZyloEvents(rcW.events)[0]}`);
  const again = await getZyloReceipt(client, rcW.hash);
  check(again?.status === 'success' && again.events.length > 0, 'getZyloReceipt decodes a mined booking transaction by hash');

  // eventTickets "fetch all" ------------------------------------------------------------------------------
  const all = await eventTicketIds(client, t.booking, eventId);
  const page = await eventTicketIds(client, t.booking, eventId, { offset: 1, limit: 2 });
  check(
    all.length === (await ev()).totalBooked && all.length >= 3,
    `eventTickets(eventId, 0, type(uint256).max) returns all ${all.length} ticket ids in one call`,
  );
  check(page.length === 2 && page[0] === all[1] && page[1] === all[2], 'eventTickets paging (offset 1, limit 2) matches');

  // waitlist skip: a queued wallet that lost its Agent ID -----------------------------------------------
  const now2 = await chainNow(client);
  const p2 = {
    name: 'E2E Waitlist Skips',
    detailsURI: '',
    price: 0n,
    capacity: 1,
    perWalletCap: 1,
    salesStart: now2,
    salesEnd: now2 + 3600,
    returnDeadline: now2 + 7200, // = startsAt: the effective deadline is one second earlier
    startsAt: now2 + 7200,
    offerWindow: 0,
  };
  const ev2 = (await send(ORGANIZER, prepareCreateEvent(t, p2))).events.find((x) => x.eventName === 'EventCreated')?.args.eventId as bigint;
  await send(HOLDER, prepareBook(t, { event: await getEvent(client, t.booking, ev2), quantity: 1, channel: 'web' }));
  const [held] = await listTickets(client, t.booking, HOLDER.address, { limit: 1 });
  check(
    held?.eventId === ev2 && held.returnDeadline === p2.startsAt && held.returnsCloseAt === p2.startsAt - 1 && held.canReturn,
    'returnDeadline = startsAt: the SDK reports the effective return deadline min(returnDeadline, startsAt - 1)',
  );
  await send(HOLDER_C, prepareJoinWaitlist(t, ev2));
  await send(HOLDER_D, prepareJoinWaitlist(t, ev2));
  // the registry owner revokes HOLDER_C's Agent ID while it waits in the queue
  const registry = d.agentIdRegistry;
  const nextId = await client.readContract({ address: registry, abi: mockAgentIdRegistryAbi, functionName: 'nextId' });
  let cId = 0n;
  for (let i = 1n; i < nextId && cId === 0n; i++) {
    const owner = await client.readContract({ address: registry, abi: mockAgentIdRegistryAbi, functionName: 'ownerOf', args: [i] }).catch(() => null);
    if (owner === HOLDER_C.address) cId = i;
  }
  const burn = await walletOf(ORGANIZER).writeContract({ account: ORGANIZER, chain: cfg.chain, address: registry, abi: mockAgentIdRegistryAbi, functionName: 'burn', args: [cId] });
  await waitForZyloReceipt(client, burn);
  const wCq = await getWaitlistStatus(client, t.booking, ev2, HOLDER_C.address);
  check(!(await isAgentIdHolder(client, registry, HOLDER_C.address)) && wCq.state === 'Queued', 'a queued wallet loses its Agent ID (still Queued until its turn)');
  const rcSkip = await send(HOLDER, prepareReturn(t, held.ticketId));
  check(
    rcSkip.events.some((x) => x.eventName === 'SeatOffered' && x.args.wallet === HOLDER_D.address) &&
      !rcSkip.events.some((x) => x.eventName === 'SeatOffered' && x.args.wallet === HOLDER_C.address),
    'on the next return the ineligible wallet is skipped and the seat is offered to the next one',
  );
  const wCn = await getWaitlistStatus(client, t.booking, ev2, HOLDER_C.address, { fromBlock: BigInt(d.deployedAtBlock) });
  check(
    wCn.state === 'None' && wCn.everJoined === true && wCn.summary.startsWith('No longer on the waitlist') && waitlistTransition('Queued', wCn) === WAITLIST_DROPPED_NOTE,
    `Queued → None is reported as "no longer on the waitlist", not an error: ${wCn.summary}`,
  );
  const wNever = await getWaitlistStatus(client, t.booking, ev2, ORDINARY.address, { fromBlock: BigInt(d.deployedAtBlock) });
  check(wNever.state === 'None' && wNever.everJoined === false && wNever.summary === 'Not on the waitlist.', 'a wallet that never joined is simply "not on the waitlist"');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
