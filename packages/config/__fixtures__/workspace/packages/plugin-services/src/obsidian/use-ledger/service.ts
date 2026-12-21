import { Context } from "effect";

export class UseLedger extends Context.Service<UseLedger, string>()("zotlit/fixture/UseLedger") {}
