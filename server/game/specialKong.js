// 癞子杠 / 皮杠. One tile leaves the hand and a replacement comes off the back
// of the wall, so the hand is the size it was and any number can be konged.
//
// The replacement goes only to its owner, exactly as `kong.js` does it:
// everyone pops the same stack and so agrees a tile was taken, but only its
// owner is told which tile it is.
export default async function specialKong(socket, schema, { tile }) {
  const [message, [, drawnReveal]] = schema.specialKong(socket.name, tile);
  socket.broadcast(message);
  socket.notify(message.subject, {
    ...message.body,
    reveal: [...message.body.reveal, [schema.drawn, drawnReveal]],
  });
}
