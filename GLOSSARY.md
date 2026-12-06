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
An external library or workspace package declared in a package manifest.
_Avoid_: Import, internal link

**Import**:
A file-to-file source reference resolved within the same `Repository`.
_Avoid_: Dependency, package link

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
