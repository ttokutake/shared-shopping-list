import { DurableObject } from "cloudflare:workers";
import { type Change, purchaseRetention, valid } from "../src/model.ts";
import { grants, Household, type identify } from "./identity.ts";
import { Store } from "./list.ts";
import { PushQueue, type Transport } from "./push.ts";
import { migrateSchema } from "./schema.ts";
import type { Registration } from "./subscription.ts";
import { type PushConfig, sender } from "./transport.ts";

export interface ListEnv extends PushConfig {
  ACCESS_AUD: string;
  ACCESS_ALLOWED_EMAILS_JSON?: string;
}

// Only the authenticated Worker constructs this envelope.
export type ListRequest = NonNullable<ReturnType<typeof identify>> & {
  change?: Change;
  registration?: Registration;
};

export class ShoppingList extends DurableObject<ListEnv> {
  #sender: Transport | undefined;
  protected get transport(): Transport | undefined {
    return this.#sender;
  }
  #push: PushQueue;
  #store: Store;
  #household: Household;
  constructor(state: DurableObjectState, env: ListEnv) {
    super(state, env);
    this.#sender = sender(env);
    const { storage } = state;
    const { store, push, household } = storage.transactionSync(() => {
      const pins = migrateSchema(storage.sql, storage.kv);
      const store = new Store(storage.sql);
      const push = new PushQueue(storage.sql);
      const household = new Household(
        storage.kv,
        grants(env.ACCESS_AUD, env.ACCESS_ALLOWED_EMAILS_JSON),
        pins,
      );
      if (!household.current()) push.discard();
      store.sweep(Date.now());
      return { store, push, household };
    });
    this.#store = store;
    this.#push = push;
    this.#household = household;
  }
  async #schedule() {
    const next = this.#store.next();
    const target = Math.min(
      next === null ? Infinity : next + purchaseRetention,
      this.#push.next() ?? Infinity,
    );
    if (!Number.isFinite(target)) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(target);
  }
  async alarm() {
    const now = Date.now();
    this.#store.clean(now, true);
    this.#push.clean(now);
    if (this.transport && this.#household.current())
      await this.#push.drain(this.transport, now);
    else this.#push.discard();
    await this.#schedule();
  }
  async fetch(req: Request) {
    const { change, registration, account, owner, binding } =
      (await req.json()) as ListRequest;
    if (!this.#household.accept(account, binding))
      return new Response(null, { status: 403 });
    const now = Date.now();
    if (registration) {
      if (!this.transport) return new Response(null, { status: 503 });
      const result = this.ctx.storage.transactionSync(() =>
        this.#push.register(registration, account, now),
      );
      await this.#schedule();
      if (result === "conflict") return new Response(null, { status: 409 });
      if (result === "limit") return new Response(null, { status: 429 });
      return Response.json({ enabled: result === "enabled" });
    }
    if (change && !valid(change, now))
      return new Response(null, { status: 400 });
    const next = change ? null : this.#store.next();
    if (change || (next !== null && next + purchaseRetention <= now)) {
      // Queue only successful mutations, in the same transaction. External I/O stays in alarm().
      this.ctx.storage.transactionSync(() => {
        this.#store.clean(now);
        const recipient = this.#household.partner(account);
        if (
          change &&
          this.#store.apply(change, now) &&
          recipient &&
          this.transport
        ) {
          // Undo returns the existing item to the shopping list. Only the notification uses "add".
          const kind = change.kind === "undo" ? "add" : change.kind;
          this.#push.enqueue(kind, recipient, now);
        }
      });
      await this.#schedule();
    }
    return Response.json({
      now,
      owner,
      items: this.#store.read(now),
      pushKey: this.transport?.publicKey,
    });
  }
}
