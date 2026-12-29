# Bind Ask questions to their target when submitted

Status: accepted

A person can keep exploring the Graph while reading an Answer. Bind a file-specific Question to its target when the person asks it, and resolve the target from the same Analysis in the browser. Each Answer offers its Stage directions as explicit actions so streaming, retrying, or reopening an Answer gives the person control over when the Graph moves.

Automatically using the current selection would make an earlier Answer change meaning as the person explores. Sending the selected path with free-form Questions would also expand what gitg sends to the model beyond the question text and digest allowed by [ADR 0009](./0009-model-never-writes-facts.md). Gitg-written Questions can use the local target immediately and show facts from the stored Graph.

The first use is file-specific suggestions for direct importers and Blast radius. Selecting a file offers those Questions alongside a visible file label. A cleared selection restores repository-wide suggestions, and previous Answers keep their targets. The Blast radius Answer gives direct and transitive counts and offers an action to open the existing Blast radius view. When a target cannot be resolved within its Analysis, the Answer explains that and leaves the Graph in place.
