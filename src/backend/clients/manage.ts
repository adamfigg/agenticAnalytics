// Command line for managing clients until there's an admin screen.
//
//   npm run client -- add --name "Joe's Bakery" --phone +18015551234 --plan plus
//   npm run client -- list
//   npm run client -- plan --phone +18015551234 --plan plus --cap 15
//   npm run client -- link --phone +18015551234      (fresh Google connect link)
import "../lib/env";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ClientStore, Plan } from "./client_store";
import { signToken } from "../lib/secret";

const [cmd, ...rest] = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

const dbPath = process.env.SQLITE_PATH?.trim() || "./data/analytics.db";
mkdirSync(dirname(dbPath), { recursive: true });
const store = new ClientStore(dbPath);
const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "") ?? "(set PUBLIC_BASE_URL)";
const link = (id: string) => `${base}/connect/google?t=${signToken(id)}`;
const plan = (v?: string): Plan => (v === "plus" ? "plus" : "basic");

function need(name: string): string {
  const v = arg(name);
  if (!v) {
    console.error(`missing --${name}`);
    process.exit(1);
  }
  return v;
}

switch (cmd) {
  case "add": {
    const c = store.add({
      name: need("name"),
      phone: need("phone"),
      plan: plan(arg("plan")),
      textQaDailyCap: arg("cap") ? Number(arg("cap")) : undefined,
      timezone: arg("tz"),
    });
    console.log(`Added ${c.name} (${c.plan}, ${c.textQaDailyCap} questions/day).`);
    console.log(`Send them this link to connect Google Analytics (valid 7 days):\n${link(c.id)}`);
    break;
  }
  case "list": {
    for (const c of store.list()) {
      console.log(`${c.name.padEnd(28)} ${c.phone.padEnd(14)} ${c.plan.padEnd(6)} cap ${String(c.textQaDailyCap).padEnd(3)} GA: ${c.gaProperty ?? "not connected"}`);
    }
    break;
  }
  case "plan": {
    const c = store.byPhone(need("phone"));
    if (!c) throw new Error("no client with that phone");
    store.setPlan(c.id, plan(need("plan")), arg("cap") ? Number(arg("cap")) : undefined);
    console.log(`${c.name} is now on ${plan(arg("plan"))}.`);
    break;
  }
  case "link": {
    const c = store.byPhone(need("phone"));
    if (!c) throw new Error("no client with that phone");
    console.log(link(c.id));
    break;
  }
  default:
    console.log("usage: npm run client -- add|list|plan|link  (see the top of src/backend/clients/manage.ts)");
}
store.close();
