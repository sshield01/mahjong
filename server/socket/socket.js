import Channel from "../lib/channel.js";
import Message from "./message.js";

export class Disconnect extends Error {}

export default class AsyncSocket {
  constructor(socket, namespace) {
    this.raw = socket;
    this.namespace = namespace;
    this.channel = new Channel();
    this.game = null;
    this.name = null;

    this.raw.on("message", ({ subject, body }, response) => {
      this.channel.send(new Message(subject, body, response));
    });

    this.raw.on("disconnect", (error) => {
      this.channel.throw(new Disconnect());
    });

    this.raw.on("error", (error) => {
      this.channel.throw(error);
    });
  }

  async recv() {
    return this.channel.recv();
  }

  async expect(subject) {
    let message;
    do {
      message = await this.recv();
    } while (message.subject !== subject);
    return message;
  }

  async send(subject, body) {
    return new Promise((resolve, reject) => {
      this.raw.send({ subject, body }, ({ error, body }) => {
        if (!error) {
          resolve(body);
        } else {
          reject(error);
        }
      });
    });
  }

  // Something the other end is told, not asked.
  //
  // `send` above takes an acknowledgement callback, which is right for the
  // direction it was written for: the client asks the server to do something
  // and waits to hear whether it worked. Going the other way there is nothing
  // to wait for -- a draw, a kong, a fresh view of the board are all statements
  // -- but every one of them went through `send` anyway, so socket.io held a
  // callback in `socket.acks` for a reply the client has never once sent. It is
  // cleared when that socket disconnects and not before, so an evening at one
  // table accumulated one per draw.
  //
  // The sharper half is that the promise `send` returns never settles either.
  // Nothing awaited it, so nothing hung; the first call site to try would have,
  // with no error to explain it.
  //
  // (This replaces a `sendNoReply` that took a whole Message and was called
  // from nowhere -- the no-ack path existed the whole time and went unused.)
  notify(subject, body) {
    this.raw.send({ subject, body });
  }

  // `socket.send(x)` is shorthand for `socket.emit("message", x)`, and that
  // shorthand exists on a socket but not on what `.to(room)` returns: in
  // socket.io 4 a BroadcastOperator has `emit` and no `send` at all. These two
  // read `this.raw.to(...).send(...)` until the upgrade, which under v4 is a
  // TypeError on a method that does not exist -- and between them they carry
  // nearly every message the game sends, so the first discard would have ended
  // the hand. Spelled out in full, they work on either version.
  broadcast(message) {
    this.raw.to(this.game).emit("message", message);
  }

  emit(message) {
    this.namespace.to(this.game).emit("message", message);
  }

  identify(name) {
    this.name = name;
  }

  join(room) {
    this.game = room;
    this.raw.join(room);
  }
}
