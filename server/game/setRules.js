import { RULES } from "../lib/rules.js";
import broadcastSchema from "./broadcastSchema.js";

// Which ruleset the table is about to play by. The host's call, and only before
// the deal: the scoring, what counts as a win, and whether 七对 exists all
// change with it, so a hand cannot be half played under each.
//
// Broadcast rather than acknowledged, because everyone needs to know. The
// ruleset lives on the schema and the client rebuilds its own `Schema` from
// what arrives, so sending the schema is all it takes for the other seats'
// buttons to start obeying the new rules -- there is no separate rules message
// and no client-side copy of any of this.
export default async function setRules(socket, schema, { rules }) {
  schema.assertStarted(false);
  if (schema.host && schema.host !== socket.name) {
    throw new Error("Only the host can choose the rules.");
  }
  if (!RULES[rules]) {
    throw new Error(`${rules} is not a ruleset.`);
  }
  schema.rules = rules;
  broadcastSchema(schema, { subject: "rules" });
}
