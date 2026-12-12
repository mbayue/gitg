# gitg

Repository intelligence and interactive graph exploration for GitHub repositories.

## Language

### Repositories & revisions

**Repository**:
A GitHub repository identified by `owner/name`.
_Avoid_: Project, codebase, repo object

**Revision**:
A Git branch or tag on a `Repository` resolved to an immutable commit SHA.
_Avoid_: Version, commit-ref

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
The selected file, or every file inside the selected folder or package, together with the files that directly or transitively import it or them.
_Avoid_: Impact set, dependents tree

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
A visual metric layer painted onto a `Graph`, such as code churn, complexity, revision diff status, or blast radius.
_Avoid_: Heatmap, mode, theme

**CodeChunk**:
A line-ranged slice of source code at a specific commit SHA, stored with its embedding for semantic search and AI citations.
_Avoid_: Snippet, document, vector

### UI

**Workspace**:
The user's active browser view of a `Repository` at a `Revision`, including active layout, filters, selected node or file, and open panels.
_Avoid_: Session, dashboard, project view


### Ask

**Question**:
A plain-language question a person types or taps about one `Analysis`.
_Avoid_: Prompt, query, message

**Answer**:
The interface composed in reply to one `Question`, built from `Answer components` that show facts of the `Analysis` it was asked about. An `Answer` never states a fact of its own.
_Avoid_: Response, reply, chat message

**Answer program**:
The OpenUI Lang text that composes one `Answer`: written by a model for a typed `Question`, or by gitg for a `Question` picked from a fixed menu. It chooses components and what each should show, and carries no repository facts.
_Avoid_: Response, markup, generated UI

**Answer component**:
A building block an `Answer program` may use. Each one is told what to show (a package name, a diagnostic code) and reads that fact from the `Analysis` itself.
_Avoid_: Widget, card, block

**World**:
The picture of one `Analysis` that `Answers` are staged on: `Islands` joined by `Bridges` on a sea. Every `Repository` gets one, at a level chosen by a fixed rule.
_Avoid_: Map, scene, graph view

**Island**:
One part of a `World`: a `Package` in a monorepo, otherwise a folder (or a kind of file when folders cannot give at least three). Its size is its file count.
_Avoid_: Node, cluster, region

**Bridge**:
A link between two `Islands` of a `World`: a workspace `Dependency` between `Packages`, or `Imports` from files in one folder to files in another, weighted by how many.
_Avoid_: Edge, connection, lane

**Stage direction**:
The part of an `Answer program` that tells the `World` what to show (focus on these `Islands`, haze where diagnostics are), never where to draw it.
_Avoid_: Camera command, animation, layout
