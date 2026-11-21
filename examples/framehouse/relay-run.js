const walls = Object.freeze([{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 1, y: 3 }, { x: 3, y: 3 }]);
const sameCell = (a, b) => a.x === b.x && a.y === b.y;

export function newGame(mode = 'classic') {
  if (!['classic', 'superagent'].includes(mode)) throw new Error('Choose a rival.');
  return {
    size: 5, walls, mode, turn: 'player', player: { x: 0, y: 0 }, rival: { x: 4, y: 0 },
    exit: { x: 4, y: 4 }, moves: 0, agentTurns: 0, result: null, lastRival: null,
  };
}

function legal(game, from, to, allowWait = false) {
  if (!to || !Number.isInteger(to.x) || !Number.isInteger(to.y) || to.x < 0 || to.y < 0 ||
      to.x >= game.size || to.y >= game.size || game.walls.some((cell) => sameCell(cell, to))) return false;
  const distance = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
  return distance === 1 || (allowWait && distance === 0);
}

export function rivalTurn(game, to, driver) {
  if (game.turn !== 'rival' || !legal(game, game.rival, to, true)) throw new Error('Choose a legal rival move.');
  const caught = sameCell(game.player, to);
  const { due, ...updated } = game;
  return {
    ...updated, rival: { x: to.x, y: to.y }, turn: caught ? 'finished' : 'player',
    result: caught ? 'caught' : null, lastRival: driver,
    agentTurns: game.agentTurns + Number(Boolean(driver.agentId)),
  };
}

export function patrol(game, driver = 'classic') {
  const { x, y } = game.rival;
  const to = { x: x === 4 ? 3 : 4, y };
  return rivalTurn(game, legal(game, game.rival, to) ? to : game.rival, { type: driver });
}

export function playerTurn(game, to, now) {
  if (game.turn !== 'player' || !legal(game, game.player, to)) throw new Error('Choose an adjacent open cell.');
  const caught = sameCell(game.rival, to);
  const escaped = sameCell(game.exit, to);
  const updated = { ...game, player: { x: to.x, y: to.y }, moves: game.moves + 1 };
  if (caught || escaped) return { ...updated, turn: 'finished', result: caught ? 'caught' : 'escaped' };
  const waiting = { ...updated, turn: 'rival' };
  return game.mode === 'classic' ? patrol(waiting) : { ...waiting, due: now + 4000 };
}
