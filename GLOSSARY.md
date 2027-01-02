# gitg

Repository intelligence and interactive graph exploration for GitHub repositories.

## Language

### Repositories & revisions

**Repository**:
A GitHub repository identified by `owner/name`.
_Avoid_: Project, codebase, repo object

**Revision**:
A Git branch, tag or commit of a `Repository`, resolved to an immutable commit SHA.
_Avoid_: Version, commit-ref

**Change**:
A file that is new, edited, moved or removed between two commits of a `Repository`, told from its path and the blob SHA that Git gives its contents. `Bloom` lights up its `Petal`; a removed file is a fallen petal.
_Avoid_: Diff, patch, delta

**Pull request**:
What GitHub calls a pull request: the commits that a branch, or a fork's branch, asks to add to another one. It opens as its newest commit compared with the one where it left its base branch.
_Avoid_: PR, merge request

**History**:
The commits of a `Repository` in the 90 days up to the open one: how many of them changed each file that gitg shows at that commit, and who made them. Merges do not count, and a moved file starts again at its new path. One person counts once: commits with the same name or the same email address are theirs. A history that was cut short says so.
_Avoid_: Churn, activity, log

**Snapshot**:
The bounded, sanitized collection of files extracted from a `Repository` archive at one `Revision`.
_Avoid_: Tarball, archive, repo-files

### Analysis & jobs

**Analysis**:
The immutable deterministic fact sheet produced for a `Repository` at one commit SHA, covering metadata, file tree, dependencies, metrics, and graph structure.
_Avoid_: Scan, report, repo-data

**AnalysisJob**:
An asynchronous background execution that computes an `Analysis` or builds a search index while streaming progress until completed, failed, or cancelled.
_Avoid_: Task, run, worker-job

**Analysis scope**:
Who may read an `Analysis`: everyone for a public `Repository`, or only callers presenting the same GitHub token that produced it for a private one.
_Avoid_: Tenant, owner, visibility

**Analyzer version**:
The version of the deterministic analysis rules that produced an `Analysis`; an `Analysis` from an older analyzer version is never reused.
_Avoid_: Engine version, schema version

### Graph & intelligence

**Graph**:
The directed node-and-edge projection of an `Analysis`, containing `repo`, `package`, `folder`, and `file` nodes connected by `contains`, `imports`, and `depends_on` edges. `contains` forms one tree in which a directory holding a `Package` appears as a `package` node instead of a `folder` node, and a `Package` at the repository root is recorded on the `repo` node instead; `depends_on` links `Package`s of the same `Repository` only.
_Avoid_: Network, map, diagram

**Community**:
A cluster of files that import each other more than they import the rest of the `Graph`, found deterministically for one `Analysis`.
_Avoid_: Group, module, cluster color

**Blast radius**:
The selected file, every file inside the selected folder or package, or every file of the `Analysis` with a `Change`, together with the files that directly or transitively import it or them.
_Avoid_: Impact set, dependents tree

**Route**:
A shortest chain of imports along which a change to one file reaches another file.
_Avoid_: Trace, chain, path between files

**Diagram**:
An AI-generated or edited Mermaid architecture visualization tied to a `Repository` and `Revision`.
_Avoid_: Chart, graph, flowchart

**Dependency**:
An external library or workspace package declared in a package manifest, or a recorded `requirements.txt` reference line.
_Avoid_: Import, internal link

**Import**:
A source reference resolved within the same `Repository`, from a file to a file, or to a package directory in languages that import whole directories (Go, Java wildcards).
_Avoid_: Dependency, package link

**ImportReference**:
One import found in a source file, resolving to a file or package directory (an `Import`), a workspace package, an external package, or unresolved.
_Avoid_: Raw import, edge, specifier

**Manifest**:
A file that declares a package's `Dependency` list or a monorepo's workspace packages, such as `package.json`, `Cargo.toml`, or `go.mod`.
_Avoid_: Lockfile, config file

**Package**:
A directory with a `Manifest` that is either the `Repository` root or a member declared by a workspace; a directory with several manifests has one `Package` per ecosystem.
_Avoid_: Module, project, workspace (that term is the UI view)

**FileMetrics**:
The deterministic size and coupling measures for every text file: lines, import count, export count, and the complexity score derived from them.
_Avoid_: Stats, file score

**Overlay**:
A visual metric layer painted onto a `Graph`, such as commits, complexity, revision diff status, or blast radius.
_Avoid_: Heatmap, mode, theme

**CodeChunk**:
A line-ranged slice of source code at a specific commit SHA, stored with its embedding for semantic search and AI citations.
_Avoid_: Snippet, document, vector

### UI

**Workspace**:
The user's active browser view of a `Repository` at a `Revision`, including active layout, filters, selected node or file, and open panels.
_Avoid_: Session, dashboard, project view

**Bloom**:
The view that draws a `Repository` as flowers instead of nodes and lines (ADR 0013). It opens as one flower, or as a garden when more than 420 connected files would share one.
_Avoid_: Flower mode, visualization, theme

**Garden**:
A place in `Bloom` with several flowers: one for each folder, `Package` or `Community`, as a person chooses. Going inside a flower shows its files, or another garden when it is still too large.
_Avoid_: Overview, map, field

**Petal**:
A file with at least one `Import` in or out, drawn in `Bloom`. Its length stands for lines of code.
_Avoid_: Node, leaf, segment

**Seed**:
A file without any `Import` in or out, drawn in the middle of its flower in `Bloom`.
_Avoid_: Orphan, isolated node, dot


### Ask

**Question**:
A plain-language question a person types or taps about one `Analysis`.
_Avoid_: Prompt, query, message

**Question target**:
The file or other entity in the `Analysis` that a `Question` refers to. It stays the same for that `Question` when the person changes their selection in the `Graph` `Workspace`.
_Avoid_: Selection, subject, context

**Answer**:
The interface composed in reply to one `Question`, built from `Answer components` that show facts of the `Analysis` it was asked about. An `Answer` never states a fact of its own.
_Avoid_: Response, reply, chat message

**Answer program**:
The OpenUI Lang text that composes one `Answer`: written by a model for a typed `Question`, or by gitg for a `Question` picked from a fixed menu. It chooses components and what each should show, and carries no repository facts.
_Avoid_: Response, markup, generated UI

**Follow-up**:
A typed `Question` read against the newest `Answer` on screen, such as "only the dev ones". It carries that `Answer`'s `Question` and `Answer program`, unless the person starts fresh.
_Avoid_: Thread, conversation, chat history

**Answer component**:
A building block an `Answer program` may use. Each one is told what to show (a package name, a diagnostic code) and reads that fact from the `Analysis` itself.
_Avoid_: Widget, card, block

**Stage direction**:
The part of an `Answer program` that offers to focus or highlight a part of the `Graph` `Workspace`, such as a `Blast radius` or `Community`. The person applies it from the `Answer`.
_Avoid_: Camera command, animation, layout
