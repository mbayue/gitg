# The model never writes facts: Answers show the Analysis by reference

Status: accepted, amended by [ADR 0012](./0012-follow-ups-carry-the-previous-answer.md)

"Ask gitg" (M5.5) lets a model compose an `Answer` from a fixed library of `Answer components`. The model chooses components and tells each one what to show (a package name, a diagnostic code); every number, name, version and path on screen is read from the stored `Analysis` by the component itself. Model-written text is limited to short labels with no digits. This extends the rule that AI never overwrites deterministic `Analysis` or `Graph` facts to the case where the AI draws the screen.

## Considered Options

- **Components read the `Analysis` by reference, with `cloud: true` (chosen):** OpenUI Gateway validates and corrects the `Answer program` while it streams. Only props such as `DependencyTable({name: "react"})` cross the model. A cached program stays correct because data is read at render time. The model cannot look at data, so every question must be answerable by composing the components; aggregation lives in components (shared dependencies, breakdowns).
- **`Query` and tools through the full prompt:** The official OpenUI mechanism and flexible, but it drops in-stream correction (`tools` and `bindings` are not sent in cloud mode), needs a larger prompt, and depends on per-model tool support that is unverified for free models.
- **The model writes values (`Metric` with a value string):** The documented OpenUI default and the simplest, but any hallucinated count would look like a deterministic fact.

## Consequences

- The model sees only a small digest (ecosystems, dependency kinds, diagnostic codes), never dependency names, paths or messages. This keeps repository text out of the prompt and limits prompt injection to choosing among known components.
- The no-digits rule on model text is enforced in the component schema; a number spelled as a word is a known residual gap.
- Adding a question type means adding or extending an `Answer component`, not changing the prompt.
- Free-model requests may be used for training, so only public analyses can be asked about.
