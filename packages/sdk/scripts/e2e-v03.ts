/**
 * v0.3 part of the local end-to-end run (called by e2e-local.ts after the booking scenario):
 *   - settlement: settlesAt from the contract == SDK formula (both branches, incl. the 24 h
 *     floor), policy text, withdraw refused one second before settlesAt and accepted at it
 *   - rooms: a 2-person room fills (both wallets get consecutive tickets; the host's pending
 *     seat counts against the cap while open); a 3-person room: friend's pending seat counts,
 *     leave + rejoin, expiry → anyone dissolves → both paid members claim full refunds
 *   - phone check-in key: link → key check-in verified through the one venue entry point and
 *     redeemed (CheckInKey) → replay rejected; a revoked key rejected; a wallet-signed proof
 *     through the same entry point
 *   - console sign-in: Agentic-Wallet-style (r||s + recovery) and browser-wallet signatures,
 *     role checks, wrong code / expired / tampered texts refused
 * Every transaction is SDK-prepared calldata, pre-flighted first (see e2e-harness.ts).
 */
import { parseEther, parseSignature } from 'viem';
import {
  bookingDomain,
  bookingTarget,
  buildCheckInIntent,
  buildSignIn,
  canDissolve,
  chainNow,
  checkInKeyFromEntropy,
  checkInTypedData,
  computeSettlesAt,
  decodeChallenge,
  decodeKeyCheckInProof,
  decodeVenueProof,
  defaultCheckInKeyExpiry,
  describeZyloEvents,
  encodeCheckInProof,
  encodeKeyCheckInProof,
  getBookingAllowance,
  getCheckInKey,
  getEvent,
  getMemberState,
  getRoom,
  getRoomHeldSeats,
  getSettlesAt,
  getWithdrawable,
  isoTime,
  isPhoneLinked,
  keyCheckInDigest,
  listRooms,
  listTickets,
  newChallenge,
  newSignInCode,
  normalizeAndVerify,
  openRoomOf,
  parseRoomLink,
  prepareBook,
  prepareClaimRoomRefund,
  prepareCreateEvent,
  prepareDissolveRoom,
  prepareGrantScanner,
  prepareJoinRoom,
  prepareLeaveRoom,
  prepareOpenRoom,
  prepareRedeemFromVenueProof,
  prepareRedeemWithCheckInKey,
  prepareRevokeCheckInKey,
  prepareSetCheckInKey,
  prepareWithdraw,
  proofFromSignedIntent,
  requireRooms,
  returnsCloseAt,
  roomActions,
  roomCountdown,
  roomIdFromEvents,
  roomsAddressOf,
  settlementPolicy,
  signInFromWalletSignature,
  signInNonceFromCode,
  signInTypedData,
  signKeyCheckIn,
  simulateOpenRoom,
  validateCheckInKey,
  validateRoomOpen,
  verifySignIn,
  verifyVenueProof,
  zyloBookingAbi,
  type requireBookingDeployment,
} from '../src/index.ts';
import {
  check,
  HOLDER,
  HOLDER_B,
  HOLDER_D,
  HOLDER_E,
  HOLDER_F,
  makeHarness,
  ok,
  ORDINARY,
  ORGANIZER,
  SCANNER,
  type Cfg,
  type Client,
} from './e2e-harness.ts';

const randomBytes32 = () => globalThis.crypto.getRandomValues(new Uint8Array(32));

export async function v03Scenario(cfg: Cfg, d: ReturnType<typeof requireBookingDeployment>, client: Client) {
  console.log('\n  v0.3: settlement, rooms, phone check-in key, console sign-in');
  const t = bookingTarget(cfg, d);
  const h = makeHarness(cfg, client);
  const chainId = cfg.chain.id;
  const created = async (rc: Awaited<ReturnType<typeof h.send>>) => rc.events.find((e) => e.eventName === 'EventCreated')?.args.eventId as bigint;

  check(t.rooms && (await roomsAddressOf(client, t.booking)) === t.rooms, `deployments.rooms ${t.rooms} == ZyloBooking.ROOMS()`);
  const rooms = requireRooms(t);

  // ------------------------------------------------------------------------------ settlement
  const now = await chainNow(client);
  const PRICE = parseEther('0.01');
  const floor = {
    name: 'E2E Settlement Floor',
    detailsURI: '',
    price: PRICE,
    capacity: 5,
    perWalletCap: 2,
    returnFeeBps: 0,
    salesStart: now,
    salesEnd: now + 3600,
    returnDeadline: now + 3600, // returns close 3 days before the start
    startsAt: now + 3 * 86_400,
    offerWindow: 0,
  };
  const late = { ...floor, name: 'E2E Settlement After Returns', returnDeadline: floor.startsAt - 3600 }; // returns close 1 h before
  const floorId = await created(await h.send(ORGANIZER, prepareCreateEvent(t, floor)));
  const lateId = await created(await h.send(ORGANIZER, prepareCreateEvent(t, late)));
  const eFloor = await getEvent(client, t.booking, floorId);
  const eLate = await getEvent(client, t.booking, lateId);
  check(
    eFloor.settlesAt === floor.startsAt - 86_400 && eFloor.settlesAt === computeSettlesAt(floor) && (await getSettlesAt(client, t.booking, floorId)) === eFloor.settlesAt,
    `24 h floor: returns close 3 days early, yet settlesAt = startsAt − 24 h (${isoTime(eFloor.settlesAt)}); contract == SDK`,
  );
  check(
    eLate.settlesAt === returnsCloseAt(late) + 1 && eLate.settlesAt === computeSettlesAt(late),
    'returns closing 1 h before the start: settlesAt = returns close + 1 s; contract == SDK',
  );
  const policy = settlementPolicy(eFloor, isoTime).text;
  check(
    policy === `Full refund until ${isoTime(floor.returnDeadline)}; organizer is paid at ${isoTime(eFloor.settlesAt)}; a cancellation before ${isoTime(eFloor.settlesAt)} refunds in full.`,
    `policy text: "${policy}"`,
  );
  await h.send(HOLDER_E, prepareBook(t, { event: eFloor, quantity: 1, channel: 'web' }));
  await h.travel(7200); // returns are closed now, settlement is still ~2 days away
  const lockedMsg = await h.rejectedWith(ORGANIZER.address, prepareWithdraw(t, floorId), 'NothingToWithdraw');
  check((await getWithdrawable(client, t.booking, floorId)) === 0n && lockedMsg, `returns closed but before settlesAt: withdraw blocked — ${lockedMsg}`);
  await h.nextBlockAt(eFloor.settlesAt - 1);
  const early = await h.sendUnchecked(ORGANIZER, prepareWithdraw(t, floorId));
  check(early.status === 'reverted', 'a withdraw mined at settlesAt − 1 s reverts');
  await h.nextBlockAt(eFloor.settlesAt);
  const atSettle = await h.sendUnchecked(ORGANIZER, prepareWithdraw(t, floorId));
  check(
    atSettle.status === 'success' && atSettle.events.some((e) => e.eventName === 'ProceedsWithdrawn' && e.args.amount === PRICE),
    `a withdraw mined exactly at settlesAt succeeds — ${describeZyloEvents(atSettle.events)[0]}`,
  );

  // ------------------------------------------------------------------------------ rooms: fill
  const now2 = await chainNow(client);
  const RP = parseEther('0.002');
  const roomEventParams = {
    name: 'E2E Room Night',
    detailsURI: '',
    price: RP,
    capacity: 6,
    perWalletCap: 1,
    returnFeeBps: 0,
    salesStart: now2,
    salesEnd: now2 + 2 * 86_400,
    returnDeadline: now2 + 2 * 86_400,
    startsAt: now2 + 3 * 86_400,
    offerWindow: 0,
  };
  const evR = await created(await h.send(ORGANIZER, prepareCreateEvent(t, roomEventParams)));
  let er = await getEvent(client, t.booking, evR);
  const selfInvite = validateRoomOpen({ host: HOLDER.address, friends: [HOLDER.address], nowSeconds: now2, salesEnd: er.salesEnd });
  const selfMsg = await h.rejectedWith(HOLDER.address, prepareOpenRoom(t, { event: er, friends: [HOLDER.address], channel: 'web' }), 'InvalidFriend');
  check(selfInvite.length === 1 && selfMsg, `inviting yourself is refused by the SDK and the contract: ${selfMsg}`);

  const sim = await simulateOpenRoom(client, t, { from: HOLDER.address, event: er, friends: [HOLDER_B.address], channel: 'web' });
  check(sim.ok && sim.call.value === RP && sim.roomId !== undefined, `pre-flight: the host pays exactly one share (${sim.call.value} wei); would open room #${sim.roomId}`);
  const rcOpen = await h.send(HOLDER, sim.call);
  const room1Id = roomIdFromEvents(rcOpen.events);
  check(
    room1Id === sim.roomId && rcOpen.events.some((e) => e.eventName === 'RoomInvited' && e.args.member === HOLDER_B.address),
    `host opens a 2-person room — ${describeZyloEvents(rcOpen.events).filter((l) => l.startsWith('Room')).join(' · ')}`,
  );
  let room1 = await getRoom(client, rooms, room1Id);
  check(
    room1.status === 'Open' && room1.joined === 1 && room1.size === 2 && room1.waitingFor.length === 1 && room1.waitingFor[0] === HOLDER_B.address,
    `getRoom: open, 1/2 paid, waiting for ${HOLDER_B.address} (${roomCountdown(room1, room1.now).text})`,
  );
  check(room1.link === `zylo://room/${room1Id}` && parseRoomLink(room1.link) === room1Id && (await openRoomOf(client, rooms, evR, HOLDER.address)) === room1Id, `deep link ${room1.link} round-trips; openRoomOf finds it`);
  er = await getEvent(client, t.booking, evR);
  check(er.available === 4 && er.roomHeldSeats === 2 && (await getRoomHeldSeats(client, t.booking, evR)) === 2, 'the room holds both seats at once: 4 of 6 left');
  const hostAllowance = await getBookingAllowance(client, t.booking, evR, HOLDER.address);
  const hostCap = await h.rejectedWith(HOLDER.address, prepareBook(t, { event: er, quantity: 1, channel: 'web' }), 'WalletCapExceeded');
  check(hostAllowance.remaining === 0 && hostCap, `the host's pending room seat counts against the cap (cap 1): ${hostCap}`);
  check(await h.rejectedWith(ORDINARY.address, prepareJoinRoom(t, room1), 'NotInvited'), 'an uninvited wallet cannot join');
  check(await h.rejectedWith(HOLDER_B.address, { ...prepareJoinRoom(t, room1), value: 0n }, 'IncorrectDeposit'), 'joining with the wrong amount is refused');
  check(
    roomActions(room1, HOLDER_B.address).includes('join') && roomActions(room1, HOLDER.address, await canDissolve(client, rooms, room1Id, HOLDER.address)).includes('dissolve'),
    'roomActions: the friend can join, the host can dissolve',
  );
  const rcJoin = await h.send(HOLDER_B, prepareJoinRoom(t, { ...room1, eventName: er.name }));
  const minted = rcJoin.events.filter((e) => e.eventName === 'TicketsBooked');
  check(
    rcJoin.events.some((e) => e.eventName === 'RoomFilled') && minted.length === 2,
    `the friend's join fills the room — ${describeZyloEvents(rcJoin.events).filter((l) => l.startsWith('Room')).join(' · ')}`,
  );
  room1 = await getRoom(client, rooms, room1Id);
  const tA = (await listTickets(client, t.booking, HOLDER.address)).find((x) => x.eventId === evR);
  const tB = (await listTickets(client, t.booking, HOLDER_B.address)).find((x) => x.eventId === evR);
  check(
    room1.status === 'Filled' && room1.firstTicketId !== null && tA?.ticketId === room1.firstTicketId && tB?.ticketId === room1.firstTicketId + 1n && tA.status === 'Active' && tB.status === 'Active',
    `both wallets hold a ticket: #${tA?.ticketId} (host) and #${tB?.ticketId} (friend), in members order`,
  );
  er = await getEvent(client, t.booking, evR);
  check(er.roomHeldSeats === 0 && er.held === 2 && er.available === 4, 'filled: the held seats became tickets (held 2, nothing left on hold)');

  // ------------------------------------------------------------------------------ rooms: leave, expire, dissolve, refund
  const now3 = await chainNow(client);
  const rcOpen2 = await h.send(HOLDER_E, prepareOpenRoom(t, { event: er, friends: [HOLDER_F.address, HOLDER_D.address], expiresAt: now3 + 3600, channel: 'claude' }));
  const room2Id = roomIdFromEvents(rcOpen2.events) as bigint;
  let room2 = await getRoom(client, rooms, room2Id);
  check(room2.size === 3 && room2.expiresAt === now3 + 3600 && room2.channelLabel === 'claude', `a 3-person room #${room2Id} expiring in 1 h`);
  await h.send(HOLDER_F, prepareJoinRoom(t, room2));
  const friendCap = await h.rejectedWith(HOLDER_F.address, prepareBook(t, { event: er, quantity: 1, channel: 'web' }), 'WalletCapExceeded');
  check(friendCap, `a joined friend's pending seat counts against their own cap: ${friendCap}`);
  const rcLeave = await h.send(HOLDER_F, prepareLeaveRoom(t, room2Id));
  const left = rcLeave.events.find((e) => e.eventName === 'RoomLeft');
  check(
    left?.args.refund === RP && (await getMemberState(client, rooms, room2Id, HOLDER_F.address)) === 'Invited' && (await getBookingAllowance(client, t.booking, evR, HOLDER_F.address)).remaining === 1,
    `the friend leaves: share refunded at once, back to Invited, cap released — ${describeZyloEvents(rcLeave.events)[0]}`,
  );
  await h.send(HOLDER_F, prepareJoinRoom(t, await getRoom(client, rooms, room2Id)));
  room2 = await getRoom(client, rooms, room2Id);
  check(room2.joined === 2 && room2.waitingFor.length === 1 && room2.waitingFor[0] === HOLDER_D.address, 'and rejoins: 2/3 paid, waiting for one friend');
  check(await h.rejectedWith(HOLDER_E.address, prepareLeaveRoom(t, room2Id), 'HostCannotLeave'), 'the host cannot leave (dissolve instead)');
  check(
    !(await canDissolve(client, rooms, room2Id, ORDINARY.address)) && (await h.rejectedWith(ORDINARY.address, prepareDissolveRoom(t, room2Id), 'CannotDissolve')),
    'before expiry only the host may dissolve',
  );
  check(await h.rejectedWith(HOLDER_E.address, prepareClaimRoomRefund(t, room2Id), 'RoomNotDissolved'), 'no refund claim while the room is open');
  await h.travel(3601);
  room2 = await getRoom(client, rooms, room2Id);
  const expiredMsg = await h.rejectedWith(HOLDER_D.address, prepareJoinRoom(t, room2), 'RoomExpired');
  check(room2.expired && roomCountdown(room2, room2.now).expired && expiredMsg, `after expiry the room cannot be joined: ${expiredMsg}`);
  check(await canDissolve(client, rooms, room2Id, ORDINARY.address), 'once expired anyone may dissolve it');
  const rcDis = await h.send(ORDINARY, prepareDissolveRoom(t, room2Id));
  er = await getEvent(client, t.booking, evR);
  check(
    rcDis.events.some((e) => e.eventName === 'RoomDissolved' && e.args.by === ORDINARY.address) && er.roomHeldSeats === 0 && er.available === 4,
    'a non-member dissolves the expired room: its 3 seats go back to the event',
  );
  const rcRefE = await h.send(HOLDER_E, prepareClaimRoomRefund(t, room2Id));
  const rcRefF = await h.send(HOLDER_F, prepareClaimRoomRefund(t, room2Id));
  const refunded = (rc: typeof rcRefE) => rc.events.find((e) => e.eventName === 'RoomRefunded')?.args.amount;
  check(refunded(rcRefE) === RP && refunded(rcRefF) === RP, `both paid members claim their full share back — ${describeZyloEvents(rcRefE.events)[0]}`);
  check(
    (await h.rejectedWith(HOLDER_E.address, prepareClaimRoomRefund(t, room2Id), 'NotJoined')) && (await h.rejectedWith(HOLDER_D.address, prepareClaimRoomRefund(t, room2Id), 'NotJoined')),
    'a second claim, or a claim by a friend who never paid, is refused',
  );
  const fRooms = await listRooms(client, rooms, HOLDER_F.address);
  check(fRooms.length === 1 && fRooms[0]?.status === 'Dissolved' && fRooms[0].members.find((m) => m.address === HOLDER_F.address)?.state === 'Refunded', 'listRooms shows the dissolved room with the friend refunded');

  // ------------------------------------------------------------------------------ phone check-in key
  await h.send(ORGANIZER, prepareGrantScanner(t, evR, SCANNER.address));
  const phone = checkInKeyFromEntropy(randomBytes32());
  const nowK = await chainNow(client);
  const selfKey = await h.rejectedWith(HOLDER.address, prepareSetCheckInKey(t, HOLDER.address, nowK + 86_400), 'InvalidCheckInKey');
  check(validateCheckInKey({ wallet: HOLDER.address, key: HOLDER.address, expiresAt: nowK + 86_400, nowSeconds: nowK }).length === 1 && selfKey, `the wallet cannot be its own phone key: ${selfKey}`);
  check(await h.rejectedWith(HOLDER.address, prepareSetCheckInKey(t, phone.address, nowK + 91 * 86_400), 'InvalidCheckInKey'), 'a phone link longer than 90 days is refused');
  const rcLink = await h.send(HOLDER, prepareSetCheckInKey(t, phone.address, defaultCheckInKeyExpiry(nowK)));
  const linked = await getCheckInKey(client, t.booking, HOLDER.address);
  check(
    rcLink.events.some((e) => e.eventName === 'CheckInKeySet') && isPhoneLinked(linked, phone.address),
    `phone linked — ${describeZyloEvents(rcLink.events)[0]}`,
  );

  const ch = newChallenge({ chainId, booking: t.booking, eventId: evR, nowSeconds: await chainNow(client) });
  const seen = decodeChallenge(ch.text); // the phone scans the scanner's QR
  const keyProof = await signKeyCheckIn(phone.privateKey, {
    chainId,
    booking: t.booking,
    eventId: seen.eventId,
    ticketId: tA.ticketId,
    challenge: seen.challenge,
    holder: HOLDER.address,
    notAfter: seen.expiresAt,
    nowSeconds: await chainNow(client),
  });
  const keyText = encodeKeyCheckInProof(keyProof);
  check(keyText.startsWith(`zylo-keycheckin:{"v":1,"c":${chainId},"b":"${t.booking}","e":"${evR}","t":"${tA.ticketId}","ch":"0x`), `the phone signs KeyCheckIn → ${keyText.length}-char zylo-keycheckin: proof`);
  const onchainKeyDigest = await client.readContract({
    address: t.booking,
    abi: zyloBookingAbi,
    functionName: 'hashKeyCheckIn',
    args: [keyProof.ticketId, keyProof.challenge, BigInt(keyProof.deadline)],
  });
  check(
    onchainKeyDigest === keyCheckInDigest(bookingDomain(chainId, t.booking), { ticketId: keyProof.ticketId, challenge: keyProof.challenge, deadline: BigInt(keyProof.deadline) }),
    'SDK KeyCheckIn digest == ZyloBooking.hashKeyCheckIn',
  );
  const decodedKey = decodeVenueProof(keyText);
  const vKey = await verifyVenueProof(client, keyText, { booking: t.booking, challenge: ch.challenge.challenge, scanner: SCANNER.address, target: t });
  check(decodedKey.kind === 'key' && vKey.ok && vKey.holder === HOLDER.address, `the venue verifier accepts it read-only (${vKey.checks.length} checks: ${vKey.checks.map((c) => c.id).join(', ')})`);
  const rcKey = await h.send(SCANNER, prepareRedeemFromVenueProof(t, decodedKey));
  check(
    rcKey.events.some((e) => e.eventName === 'TicketRedeemed' && e.args.method === 3 && e.args.holder === HOLDER.address),
    `scanner redeems the phone proof (CheckInKey) — ${describeZyloEvents(rcKey.events).find((l) => l.startsWith('Ticket #'))}`,
  );
  const vReplay = await verifyVenueProof(client, keyText, { booking: t.booking, scanner: SCANNER.address, target: t });
  const replayMsg = await h.rejectedWith(SCANNER.address, prepareRedeemWithCheckInKey(t, decodeKeyCheckInProof(keyText)), 'TicketNotActive');
  check(!vReplay.ok && replayMsg, `replaying the phone proof is rejected: ${replayMsg}`);

  const phoneB = checkInKeyFromEntropy(randomBytes32());
  await h.send(HOLDER_B, prepareSetCheckInKey(t, phoneB.address, defaultCheckInKeyExpiry(await chainNow(client), 7)));
  const rcRevoke = await h.send(HOLDER_B, prepareRevokeCheckInKey(t));
  const revoked = await getCheckInKey(client, t.booking, HOLDER_B.address);
  check(rcRevoke.events.some((e) => e.eventName === 'CheckInKeyRevoked') && revoked.key === null && !revoked.active, `a second holder links and then unlinks a phone — ${describeZyloEvents(rcRevoke.events)[0]}`);
  const ch2 = newChallenge({ chainId, booking: t.booking, eventId: evR, nowSeconds: await chainNow(client) });
  const revokedProof = await signKeyCheckIn(phoneB.privateKey, {
    chainId,
    booking: t.booking,
    eventId: evR,
    ticketId: tB.ticketId,
    challenge: ch2.challenge.challenge,
    holder: HOLDER_B.address,
    nowSeconds: await chainNow(client),
  });
  const vRevoked = await verifyVenueProof(client, encodeKeyCheckInProof(revokedProof), { booking: t.booking, scanner: SCANNER.address, target: t });
  const revokedMsg = await h.rejectedWith(SCANNER.address, prepareRedeemWithCheckInKey(t, revokedProof), 'NoCheckInKey');
  check(
    !vRevoked.ok && vRevoked.checks.find((c) => c.id === 'key-registered')?.ok === false && revokedMsg,
    `a proof from the revoked phone key is rejected (verifier: key not registered; chain: ${revokedMsg})`,
  );

  // the same entry point still takes wallet-signed proofs
  const nowW = await chainNow(client);
  const wIntent = buildCheckInIntent({ signer: HOLDER_B.address, eventId: evR, ticketId: tB.ticketId, challenge: ch2.challenge.challenge, notAfter: ch2.challenge.expiresAt, nowSeconds: nowW });
  const wDomain = bookingDomain(chainId, t.booking);
  const ps = parseSignature(await HOLDER_B.signTypedData(checkInTypedData(wDomain, wIntent)));
  const { signature: wSig } = await normalizeAndVerify(wDomain, wIntent, { signature: `${ps.r.slice(2)}${ps.s.slice(2)}`, signatureRecovery: `0${ps.yParity}` });
  const walletText = encodeCheckInProof(
    proofFromSignedIntent({ chainId, booking: t.booking, eventId: evR, ticketId: tB.ticketId, challenge: ch2.challenge.challenge, intent: wIntent, signature: wSig }),
  );
  const decodedWallet = decodeVenueProof(walletText);
  const vWallet = await verifyVenueProof(client, walletText, { booking: t.booking, challenge: ch2.challenge.challenge, scanner: SCANNER.address, target: t });
  const rcWallet = await h.send(SCANNER, prepareRedeemFromVenueProof(t, decodedWallet));
  check(
    decodedWallet.kind === 'wallet' && vWallet.ok && rcWallet.events.some((e) => e.eventName === 'TicketRedeemed' && e.args.method === 1),
    'without a phone, a wallet-signed zylo-checkin: proof goes through the same verifier and redeems (SignedCheckIn)',
  );

  // ------------------------------------------------------------------------------ console sign-in
  const { code, nonce } = newSignInCode();
  check(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/.test(code) && signInNonceFromCode(code.toLowerCase().replace(/-/g, ' ')) === nonce, `one-time code ${code} → nonce (case/spacing-insensitive)`);
  const nowS = await chainNow(client);
  const orgMsg = buildSignIn({ wallet: ORGANIZER.address, nonce: code, nowSeconds: nowS });
  const os = parseSignature(await ORGANIZER.signTypedData(signInTypedData(chainId, orgMsg)));
  const { text: orgText } = await signInFromWalletSignature(chainId, orgMsg, { signature: `${os.r.slice(2)}${os.s.slice(2)}`, signatureRecovery: `0${os.yParity}` });
  check(orgText.startsWith(`zylo-signin:{"v":1,"c":${chainId},"w":"${ORGANIZER.address}","n":"${nonce}","i":${orgMsg.issuedAt},"x":${orgMsg.expiresAt},"sig":"0x`), 'Agentic-Wallet-style signature (r||s + recovery) → zylo-signin: text');
  const vOrg = await verifySignIn(orgText, { expectedNonce: code, now: nowS + 60, chainId, client, target: t });
  check(vOrg.ok && vOrg.wallet === ORGANIZER.address && vOrg.roles?.isOrganizer === true, `console verifies the organizer sign-in (${vOrg.checks.map((c) => c.id).join(', ')})`);

  const scanMsg = buildSignIn({ wallet: SCANNER.address, nonce, ttlSeconds: 3600, nowSeconds: nowS });
  const scanSig = await SCANNER.signTypedData(signInTypedData(chainId, scanMsg)); // browser wallet: eth_signTypedData_v4
  const { text: scanText } = await signInFromWalletSignature(chainId, scanMsg, { signature: scanSig });
  const vScan = await verifySignIn(scanText, { expectedNonce: nonce, now: nowS + 60, chainId, client, target: t });
  check(vScan.ok && vScan.roles?.isOrganizer === false && vScan.roles.scannerEvents.includes(evR), `a door-staff wallet signs in as scanner for event #${evR} (browser-wallet signature)`);

  const ordMsg = buildSignIn({ wallet: ORDINARY.address, nonce, nowSeconds: nowS });
  const { text: ordText } = await signInFromWalletSignature(chainId, ordMsg, { signature: await ORDINARY.signTypedData(signInTypedData(chainId, ordMsg)) });
  const vOrd = await verifySignIn(ordText, { expectedNonce: nonce, now: nowS + 60, chainId, client, target: t });
  check(!vOrd.ok && vOrd.checks.find((c) => c.id === 'signature')?.ok && vOrd.checks.find((c) => c.id === 'role')?.ok === false, 'a valid signature from a wallet with no organizer/scanner role is refused');
  check(!(await verifySignIn(orgText, { expectedNonce: newSignInCode().code, now: nowS + 60 })).ok, "a sign-in for another console's code is refused");
  check(!(await verifySignIn(orgText, { expectedNonce: code, now: orgMsg.expiresAt })).ok, 'an expired sign-in is refused');
  const tampered = orgText.replace(ORGANIZER.address, HOLDER.address);
  const vTampered = await verifySignIn(tampered, { expectedNonce: code, now: nowS + 60 });
  check(!vTampered.ok && vTampered.checks.find((c) => c.id === 'signature')?.ok === false, 'a sign-in text with the wallet swapped fails the signature check');
  ok(`v0.3 done (rooms ${room1Id} filled, ${room2Id} dissolved; phone key ${phone.address.slice(0, 10)}…)`);
}

