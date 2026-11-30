// 릴레이 서버 통합 테스트: 방 생성 → 코드 입장 → 무브 릴레이 → 퇴장 알림
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 8181;
const URL = `ws://127.0.0.1:${PORT}`;

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    ws.inbox = [];
    ws.waiters = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      const waiter = ws.waiters.shift();
      if (waiter) waiter(msg);
      else ws.inbox.push(msg);
    });
    ws.next = () =>
      new Promise((res, rej) => {
        if (ws.inbox.length) return res(ws.inbox.shift());
        ws.waiters.push(res);
        setTimeout(() => rej(new Error('메시지 수신 타임아웃')), 3000);
      });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

function assert(cond, label) {
  if (!cond) throw new Error(`실패: ${label}`);
  console.log(`  ✓ ${label}`);
}

async function main() {
  const server = spawn('node', ['index.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT },
    stdio: 'inherit',
  });
  await new Promise((r) => setTimeout(r, 500));

  try {
    // 1) 방 생성
    const host = await connect();
    host.send(JSON.stringify({ type: 'create' }));
    const roomMsg = await host.next();
    assert(roomMsg.type === 'room' && roomMsg.player === 0, '방 생성 응답');
    assert(/^[A-Z2-9]{6}$/.test(roomMsg.code), `방 코드 형식 (${roomMsg.code})`);

    // 2) 잘못된 코드 입장
    const stranger = await connect();
    stranger.send(JSON.stringify({ type: 'join', code: 'XXXXXX' }));
    const errMsg = await stranger.next();
    assert(errMsg.type === 'error', '존재하지 않는 방 코드 거부');
    stranger.close();

    // 3) 정상 입장 → 양쪽 start
    const guest = await connect();
    guest.send(JSON.stringify({ type: 'join', code: roomMsg.code }));
    const joinedMsg = await guest.next();
    assert(joinedMsg.type === 'joined' && joinedMsg.player === 1, '입장 응답');
    const startHost = await host.next();
    const startGuest = await guest.next();
    assert(startHost.type === 'start' && startGuest.type === 'start', '양쪽 start 수신');
    assert(startHost.first === startGuest.first, '선 플레이어 일치');
    assert([0, 1].includes(startHost.first), '선 플레이어 인덱스 유효');

    // 4) 무브 릴레이 (iOS 클라이언트와 동일한 인코딩: from/to/promotion)
    const move = { from: 51, to: 35 };
    host.send(JSON.stringify({ type: 'move', move }));
    const relayed = await guest.next();
    assert(relayed.type === 'move' && relayed.move.from === 51 && relayed.move.to === 35,
      '무브 릴레이 (호스트→게스트)');

    const move2 = { from: 9, to: 1, promotion: 'queen' };
    guest.send(JSON.stringify({ type: 'move', move: move2 }));
    const relayed2 = await host.next();
    assert(relayed2.type === 'move' && relayed2.move.to === 1 && relayed2.move.promotion === 'queen',
      '무브 릴레이 (게스트→호스트, 프로모션 포함)');

    // 5) 퇴장 알림
    guest.close();
    const leftMsg = await host.next();
    assert(leftMsg.type === 'left', '상대 퇴장 알림');
    host.close();

    // 6) 게임별 방 구분: 틱택토 방은 틱택토에서만, 체스(game 생략) 방은 체스에서만 입장
    const tttHost = await connect();
    tttHost.send(JSON.stringify({ type: 'create', game: 'tictactoe' }));
    const tttRoom = await tttHost.next();
    assert(tttRoom.type === 'room', '틱택토 방 생성');

    const chessGuest = await connect();
    chessGuest.send(JSON.stringify({ type: 'join', code: tttRoom.code }));
    const wrongGame = await chessGuest.next();
    assert(wrongGame.type === 'error' && wrongGame.reason === 'room_not_found', '체스 앱으로 틱택토 방 입장 거부');
    chessGuest.close();

    const tttGuest = await connect();
    tttGuest.send(JSON.stringify({ type: 'join', code: tttRoom.code, game: 'tictactoe' }));
    assert((await tttGuest.next()).type === 'joined', '틱택토 앱으로 틱택토 방 입장');
    await tttHost.next();
    await tttGuest.next();
    tttHost.send(JSON.stringify({ type: 'move', move: { cell: 5 } }));
    const tttMove = await tttGuest.next();
    assert(tttMove.type === 'move' && tttMove.move.cell === 5, '틱택토 수 릴레이');
    tttGuest.close();
    tttHost.close();

    const chessHost = await connect();
    chessHost.send(JSON.stringify({ type: 'create' }));
    const chessRoom = await chessHost.next();
    const tttStranger = await connect();
    tttStranger.send(JSON.stringify({ type: 'join', code: chessRoom.code, game: 'tictactoe' }));
    const wrongGame2 = await tttStranger.next();
    assert(wrongGame2.type === 'error' && wrongGame2.reason === 'room_not_found', '틱택토 앱으로 체스 방 입장 거부');
    tttStranger.close();
    chessHost.close();

    console.log('\n모든 테스트 통과 ✅');
  } finally {
    server.kill();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
