# M4 research: graphology for the graph engine

Probed on Windows, Bun 1.4.5, in a scratch project (`$env:TEMP\gitg-m4-graphology`). Source links point at the graphology monorepo tag `0.26.0`, the only release tag upstream, which holds all the packages. Timings are single cold runs on one dev PC; treat them as orders of magnitude.

## Summary of decisions

- **Packages:** `graphology@0.26.0`, `graphology-communities-louvain@2.0.2`, `graphology-types@0.24.8`, `graphology-traversal@0.3.1` are all the current npm `latest`. All are plain JS with bundled `.d.ts`. The only runtime import outside the graphology family is `events` (an npm dependency, browser-safe). Fine for an isomorphic engine.
- **Graph type:** use `MultiDirectedGraph({ allowSelfLoops: false })` with explicit, deterministic edge keys `${type}:${source}->${target}`. Dedupe with `graph.hasEdge(key)`. A simple `DirectedGraph` cannot hold two edge types on the same ordered pair, and the export size is identical.
- **Louvain:** run it on a separate `UndirectedGraph` holding only file nodes, with summed `weight` per unordered file pair. Pass a seeded `rng` (or `randomWalk: false`). Build the input in a canonical order (sorted node keys, sorted edge keys), because the partition depends on insertion order.
- **Community ids:** dense integers `0..count-1`, identical across seeded runs. They are arbitrary labels and will shift when the graph changes. Relabel them (for example by each community's smallest member key) if stable colours across snapshots matter.
- **Degree:** there is no built-in filter by edge type. Count `imports` edges in one `forEachEdge` pass.
- **Blast radius:** write a short BFS loop over `forEachInEdge` that filters `type === "imports"`. `graphology-traversal` cannot filter by edge type.
- **Wire format:** at 15.6k nodes / 115.6k edges the export is 30.3 MB raw and 2.6 MB gzipped. `Graph.from` takes about 0.3-0.4 s. Keep the edge keys: dropping them saves about a third but loses byte-identical exports and typed key lookup.

## 1. Versions, ESM/TS, purity

`npm view <pkg> version` matched the installed versions above. From the installed `package.json` files:

| package | entry points | runtime deps |
|---|---|---|
| graphology 0.26.0 | `exports`: `import` → `dist/graphology.mjs`, `require` → `dist/graphology.cjs.js`, `types` → `dist/graphology.d.ts` | `events ^3.3.0`; peer `graphology-types >=0.24.0` |
| graphology-communities-louvain 2.0.2 | CJS `index.js` + `index.d.ts` | `graphology-indices`, `graphology-utils`, `mnemonist`, `pandemonium` |
| graphology-traversal 0.3.1 | CJS `index.js` + `index.d.ts` | `graphology-indices`, `graphology-utils` |
| graphology-types 0.24.8 | types only | none |

- `graphology.mjs` line 1 is its only import: `import { EventEmitter } from 'events';`.
- `bun build --target browser` bundled graphology (127 KB) and the traversal probe (152 KB) with no errors. Bun substituted its `node:events` shim. Vite would resolve the npm `events` package.
- Louvain and traversal are CJS. Bun and Vite both import them through ESM default import interop (`import louvain from "graphology-communities-louvain"`).
- `tsc 7.0.2 --strict --moduleResolution bundler` type-checked all probe scripts with 0 errors.

## 2. Multi graph vs simple graph

Source: [graph.js](https://github.com/graphology/graphology/blob/0.26.0/src/graphology/src/graph.js). Output from the probe `p1-basics.ts`:

```
simple: 2nd edge same pair -> UsageGraphError Graph.addEdgeWithKey: an edge linking "a" to "b" already exists. ...
multi size 2 edges(a,b) [ "contains:a->b", "imports:a->b" ] outDegree(a) 2 outNeighbors [ "b" ]
multi.edge(a,b) -> UsageGraphError
```

- Calling `new DirectedGraph({ multi: true })` throws (`inconsistent indication that the graph should be multi`). Use `MultiDirectedGraph` or `new Graph({ type: "directed", multi: true })`.
- A multi graph allows one `imports` and one `depends_on` edge between the same pair, which a simple graph does not. The one-edge-per-type-per-pair rule is then enforced by the typed key plus `hasEdge(key)`.
- Costs of a multi graph: `graph.edge(s, t)` throws, so look edges up by typed key instead. `outDegree` counts every parallel edge. `outNeighbors` yields each neighbour once.
- Size and speed are the same for both (§4). `options.multi` is serialized, so `Graph.from` recreates the right class.

## 3. Louvain

Sources: [communities-louvain/index.js](https://github.com/graphology/graphology/blob/0.26.0/src/communities-louvain/index.js) and [indices/louvain.js](https://github.com/graphology/graphology/blob/0.26.0/src/indices/louvain.js).

- **Options and defaults** (`DEFAULTS` in `index.js`): `nodeCommunityAttribute: 'community'`, `getEdgeWeight: 'weight'` (attribute name, getter function, or `null` for unweighted), `fastLocalMoves: true`, `randomWalk: true`, `resolution: 1`, `rng: Math.random`.
- **API:** `louvain(g)` returns a `{node: id}` map. `louvain.assign(g)` writes the id to a node attribute. `louvain.detailed(g)` also returns `count`, `modularity`, `dendrogram`, and other details.
- **Graph type:** an `undirected` graph runs `undirectedLouvain`. A `directed` graph runs the Dugué and Perez directed modularity variant. A `mixed` graph throws. The probe confirmed that a directed multi graph is accepted. Our spec asks for the undirected projection, so build an `UndirectedGraph`. `updateEdge(a, b, x => ({ weight: (x.weight ?? 0) + w }))` merges a→b and b→a into one edge (probe result: weight 2+3 gave `{weight: 5}`, size 1).
- **Randomness:** `rng` is used only through `pandemonium/random-index` when `randomWalk` is true. Ties are broken deterministically (`tieBreaker` compares community indices). The index is built from `forEachNode` and `forEachEdge` order, so **insertion order matters**.

Probe `p2-louvain.ts` (mulberry32 seed 42; synthetic folder-clustered imports):

```
== 5000 files / 30000 imports -> projection order=5000 size=27769 (145 ms)
seeded run 0: 74 ms modularity=0.7754 count=86 maxId=85 denseIdsZeroToCountMinus1=true nonNegInts=true hash=7688e9601918388a
seeded run 1: 53 ms ... hash=7688e9601918388a
seeded run 2: 71 ms ... hash=7688e9601918388a
seeded runs identical: true
default Math.random runs identical: false
randomWalk:false runs identical: true
reversed insertion order, same seed -> identical partition hash: false

== 15000 files / 100000 imports -> projection order=15000 size=91938 (472 ms)
seeded run 0: 249 ms modularity=0.7773 count=148 maxId=147 denseIdsZeroToCountMinus1=true ... hash=aa4773ce1ef9bb1a
seeded run 1: 184 ms ... hash=aa4773ce1ef9bb1a
seeded run 2: 215 ms ... hash=aa4773ce1ef9bb1a
louvain.assign: 173 ms
```

Building the projection costs more than running Louvain (472 ms vs about 200 ms). If that matters, accumulate pair weights in a `Map` first and then add the edges in sorted order, which also produces the canonical order.

## 4. Export format and size

Source: `serializeNode`, `serializeEdge`, and `export()`/`import()` in [graph.js](https://github.com/graphology/graphology/blob/0.26.0/src/graphology/src/graph.js) and [serialization.js](https://github.com/graphology/graphology/blob/0.26.0/src/graphology/src/serialization.js).

```json
{"options":{"type":"directed","multi":true,"allowSelfLoops":true},"attributes":{},
 "nodes":[{"key":"a"},{"key":"b"}],
 "edges":[{"key":"imports:a->b","source":"a","target":"b","attributes":{"type":"imports","weight":2,"typeOnly":false}}]}
```

- A node is serialized as `{key, attributes?}` and an edge as `{key, source, target, attributes?}`. `attributes` is omitted when empty. `undirected: true` appears only in mixed graphs.
- `export()` **always writes `key`**, including auto-generated keys (`geid_80_0`).
- On import, `key` is optional: edges without it get generated keys (probe: `from() without edge key -> [ "geid_82_0" ]`).

Probe `p3-export.ts` (15,621 nodes incl. repo/packages/folders; 115,619 edges incl. 100k imports; file nodes carry `kind,path,language,loc,inDegree,outDegree,community`; edges carry `type,weight,typeOnly`):

| variant | raw JSON | gzip (`Bun.gzipSync`) | `JSON.parse` | `Graph.from` | byte-identical rebuild |
|---|---|---|---|---|---|
| multi, auto keys | 22.66 MB | 2.07 MB | 153 ms | 439 ms | **no** |
| multi, typed keys | 30.26 MB | 2.59 MB | 95 ms | 325 ms | yes |
| simple, typed keys | 30.26 MB | 2.59 MB | 154 ms | 409 ms | yes |
| typed keys stripped before storing | 20.23 MB | 1.69 MB | n/a | 531 ms | keys regenerated as `geid_*` |

`export()` took 41-59 ms and `JSON.stringify` 79-109 ms. Repeated paths account for most of the size. If 30 MB of JSONB per snapshot is too much, strip `key` at write time and re-add edges with `addEdgeWithKey(typedKey(...))` on load, instead of using `Graph.from` directly. On-disk JSONB size and TOAST compression were not measured.

## 5. Degree by edge type

`inDegree`/`outDegree` count all edge types (3.7 ms for all nodes). graphology has no option to filter them by type. Probe `p4-degree-bfs.ts`:

```
imports degree via one forEachEdge pass: 159.2 ms
imports degree via per-node forEachIn/OutEdge: 159.3 ms; agree=true
```

Both approaches are O(E). The single `forEachEdge` pass is simpler.

## 6. Blast radius traversal

[traversal/bfs.js](https://github.com/graphology/graphology/blob/0.26.0/src/traversal/bfs.js): `bfsFromNode(graph, node, cb(key, attrs, depth), { mode })` walks `forEach<Mode>Neighbor`, so `mode: 'inbound'` follows **every** in-edge type. Returning `true` from the callback stops descent below that node, which gives a depth limit. There is no way to filter by edge type. A 12-line hand loop works instead (`queue` array plus a `Map` of node to depth, `forEachInEdge` with `a.type === "imports"`):

```
hand BFS reversed imports maxDepth=1: reached=17 in 0.2 ms
hand BFS reversed imports maxDepth=3: reached=347 in 1.0 ms
hand BFS reversed imports maxDepth=Infinity: reached=14991 in 72.2 ms
graphology-traversal bfsFromNode inbound depth<=3 (all edge types): reached=382 in 2.1 ms   <- includes contains parents
```

## 7. Determinism pitfalls

- **Nodes and edges:** iteration follows insertion order, because `_nodes` and `_edges` are `Map`s and `export()` iterates them directly. Probe: `nodes() order: [ "file:z", "10", "2", "file:a" ]`.
- **Neighbour and adjacency iteration:** uses plain objects keyed by neighbour, so **integer-like keys come first in ascending order**. Probe: inserted `file:a, 10, 2` → `forEachOutEdge` order `[ "2", "10", "file:a" ]`. Kind-prefixed keys such as `file:…` avoid this.
- **Parallel edges between one pair:** in a multi graph they did not come back in insertion order (`edges(a,b)` returned `contains` before `imports`). Sort if order matters.
- **Auto-generated edge keys:** they are `geid_<instance counter starting at a random byte>_<n>` (`incrementalIdStartingFromRandomByte`), so they differ per instance and per process. Probe: `geid_80_0` then `geid_81_0`. Always pass explicit keys.
- **Louvain:** results depend on node and edge insertion order and on `rng`. Canonicalise the order and seed the rng, or pass `randomWalk: false`.
