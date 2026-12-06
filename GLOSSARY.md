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

### Graph & intelligence

**Graph**:
The directed node-and-edge projection of an `Analysis`, containing `repo`, `package`, `folder`, and `file` nodes connected by `contains`, `imports`, and `depends_on` edges.
_Avoid_: Network, map, diagram

**Diagram**:
An AI-generated or edited Mermaid architecture visualization tied to a `Repository` and `Revision`.
_Avoid_: Chart, graph, flowchart

**Dependency**:
An external library or workspace package declared in a package manifest, or a `requirements.txt` line recorded as a reference (marked with `reference` and not followed).
_Avoid_: Import, internal link

**Import**:
A source reference resolved within the same `Repository`, from a file to a file, or to a package directory in languages that import whole directories (Go, Java wildcards).
_Avoid_: Dependency, package link

**ImportReference**:
One import statement found in a source file, recorded with its specifier and what it resolved to: a file (an `Import`), a workspace package, an external package, or nothing.
_Avoid_: Raw import, edge, specifier

**Manifest**:
A file that declares a package's `Dependency` list or a monorepo's workspace packages, such as `package.json`, `Cargo.toml`, or `go.mod`.
_Avoid_: Lockfile, config file

**Package**:
A directory with a `Manifest` that is either the `Repository` root or a member declared by a workspace; a root with several manifests has one `Package` per ecosystem.
_Avoid_: Module, project, workspace (that term is the UI view)

**FileMetrics**:
The deterministic size and coupling measures for one source file: lines, import count, export count, and the complexity score derived from them.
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
