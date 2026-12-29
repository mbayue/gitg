# A follow-up carries the previous answer, and never a stored name

Status: accepted

Each typed `Question` used to reach the model alone, so "now only the dev ones" could not work. A typed `Question` now carries the `Question` and `Answer program` it follows up on: the newest answer on screen, shown above the input with a way to start fresh.

[ADR 0009](./0009-model-never-writes-facts.md) still holds. The program names components and what the person typed, never a fact. Answers gitg wrote about a selected file or a tapped row hold a name read from the stored `Analysis`, so they cannot be followed up on, and an older answer is not used in their place because the person is no longer looking at it.

## Considered Options

- **The browser sends the previous question and program (chosen):** no server state, no accounts, and the person sees what is carried. The server treats both as visitor text: length-capped, refused unless the program parses as a usable `Answer` of this library, and put in a delimited untrusted block.
- **Keep the conversation on the server:** nothing to validate, but it needs a session, storage and expiry for a feature that only looks one answer back.
- **Send every earlier turn:** the usual chat shape. It grows without a bound, and an `Answer` is complete on its own, so the newest one already holds what the earlier ones settled.
- **Ask the model for a patch (OpenUI edit mode):** fewer tokens, but the programs are a few lines long, and a cached patch means nothing without its base.

## Consequences

- The answer cache keys on the previous question and program too, so follow-ups are shared less often than fresh questions and spend more of the daily limit.
- Only one step back is carried. "Go back to the first one" does not work.
- `cloud: true` is gone from the prompt: `@openuidev/lang-core` 1.4 deprecates it, and OpenUI documents that Gateway reads the library from the ordinary prompt and accepts every prompt option. The reason ADR 0009 gives against `Query` (Gateway dropping `tools` and `bindings`) no longer applies; its other reasons do.
- `$variables` are taught by gitg's own rule and examples, for `FilterBy` only. OpenUI's `bindings` option would also teach arithmetic and functions such as `@Count`, which would let a program compute a number.
