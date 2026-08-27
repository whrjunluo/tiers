# Project Ubiquitous Language Discovery Design

Status: user-approved design, pending implementation plan

## Purpose

`dev-workflow` already knows when Ubiquitous Language matters, but a fresh execution session cannot reliably discover the project's authoritative glossary. This change adds a small operational seam from project declaration to selective glossary loading and conflict stop. It does not put product vocabulary into the global skill.

The desired result is that a Slice involving business objects, states, API fields, or cross-client contracts can locate one authoritative glossary, load only relevant entries, carry those meanings into the Concept Brief, and stop when authorities disagree. Unrelated UI/style work remains unchanged.

## Non-goals

- No Doctor or other product code changes.
- No medical or project-specific glossary entries in tiers.
- No public skill, controller field, workflow schema, or mandatory phase.
- No automatic loading of a whole knowledge base.
- No network glossary protocol in the first Slice. A central glossary must be locally readable; multiple repositories may point to the same checked-out file.
- No attempt to infer product semantics from code or to make a script adjudicate semantic conflicts.

## Considered approaches

### Reference-only convention

Add an exact declaration marker and prose instructions. This is smallest, but path normalization, duplicate detection, and section slicing remain inconsistent across sessions. It does not sufficiently close the current discovery gap.

### Fixed declaration plus private resolver — selected

Keep the trigger and stop rule in the Router, put the protocol in a private reference, and provide a private resolver for deterministic discovery and Markdown section loading. The interface is small and conditional; ordinary tasks never invoke it.

### Controller or schema integration

Add glossary fields and a completion gate to the workflow controller. This would make an optional project concern part of every task's public state and repeat the shallow control-plane growth that the Kernel was designed to remove. It is deferred.

## Project declaration contract

An authoritative project instruction entry declares exactly one glossary target using an exact line:

```text
Ubiquitous Language: <path>
```

The declaration may live in an applicable `AGENTS.md` or in another project knowledge entry explicitly supplied to the resolver. Relative paths resolve from the declaring file. Absolute paths are allowed for a shared local checkout.

All applicable declarations are normalized to canonical filesystem paths:

- zero declarations for a semantics-dependent Slice: `BLOCKED glossary-declaration-missing`;
- one canonical target: continue;
- repeated declarations resolving to the same target: one authority, continue;
- declarations resolving to different targets: `BLOCKED glossary-authority-conflict`;
- missing or unreadable target: `BLOCKED glossary-target-unavailable`.

For multi-repository work, each repository keeps only the marker and loading condition. All markers must resolve to the same central file. Repositories must not copy glossary content into local instruction files.

## Trigger and loading flow

The Router activates this mechanism only when the Current Slice depends on at least one of:

- a domain/business object;
- a business state, type, or lifecycle;
- an API field whose domain meaning affects behavior;
- a contract shared across clients, services, or repositories.

Pure styling, spacing, layout, equivalent assets, and other work with no domain-semantic dependency do not activate it.

When activated:

1. Resolve the applicable project instruction entries and the unique glossary target.
2. Read only the glossary heading index. Do not send the whole file into model context.
3. Select headings related to the Current Slice's business nouns, states, or API fields.
4. Load those exact Markdown sections and any definitions they directly link to.
5. Build the Slice's Ubiquitous Language block.
6. Compare the selected meanings with the current user's decision, confirmed API contract, and relevant code/tests.
7. Continue only if the dependent meanings are unambiguous.

If no relevant entry can be identified without guessing, report the searched concepts and stop the semantics-dependent work. The Agent does not broaden the read to the entire glossary as a fallback.

## Private resolver

Add `scripts/glossary-resolve.py` as a private deep seam. It hides declaration parsing, path normalization, duplicate detection, Markdown heading indexing, and exact section slicing.

Its public operations are intentionally small:

```text
discover --repo <root> --scope <path> [--entry <file> ...]
load --source <canonical-path> --section <exact-heading> [--section ...]
```

`discover` examines the applicable `AGENTS.md` chain from repository root to scope plus explicitly supplied knowledge entries. It returns the canonical source and headings without glossary bodies. `load` returns only exact requested sections. Both use non-zero exits and stable human-readable `BLOCKED <reason>` output for missing, conflicting, or unavailable authorities.

The resolver does not decide whether a task is semantic, choose a product meaning, compare prose meanings, create a glossary, or write project files. Those remain Router/owner responsibilities.

## Authority and conflict behavior

Meanings are evaluated in this order:

1. user decision explicitly made in the current turn;
2. the unique project glossary;
3. a confirmed API contract;
4. current code and behavior tests.

Lower sources provide implementation evidence but cannot override a higher confirmed domain meaning. Lexical differences are allowed when the mapping is explicit and behavior is consistent.

When meanings conflict, the session reports only:

```text
Semantic conflict:
  term:
  authorities and meanings:
  dependent Current Slice behavior:
  conceptual owner decision needed:
```

It stops the implementation that depends on that meaning. Independent work may continue only when it does not pre-decide or obscure the blocked concept. The executor must not choose the convenient code field, merge two concepts, invent an alias, or silently prefer the API.

## Concept Brief integration

The private Concept Brief reference gains a Slice-scoped block:

```text
Ubiquitous language:
  source: <canonical glossary path + selected headings>
  terms:
    - term:
      definition:
      avoid:
      maps: <technical field> -> <domain concept>
```

Only terms needed by the Current Slice are carried. This is not a new asset or controller state. For a short single-session task it may remain in conversation; cross-session or cross-executor work places the same block in the existing Concept Brief.

## Router and reference boundaries

`skills/dev-workflow/SKILL.md` keeps only:

- the observable trigger;
- a link to the private Ubiquitous Language reference;
- the unique-authority/conflict stop invariant.

The target is no more than five net new Router lines from the current 182-line baseline. The line target is reported, not turned into a gameable test gate.

`skills/dev-workflow/references/ubiquitous-language.md` owns declaration discovery, selective loading, authority order, conflict output, multi-repository behavior, and common mistakes. `design-lenses.md` retains the design lens and routes operational discovery to this reference rather than duplicating it.

## Testing strategy

Use product-neutral filesystem fixtures and deterministic tests. Do not add medical terms, source-string pseudo-behavior checks, or a large model-eval evidence chain.

The minimum behavior set covers:

- one project declaration resolves a readable central glossary;
- two repositories resolve to the same canonical glossary;
- heading discovery omits section bodies;
- loading one section does not output unrelated sections;
- zero declarations fails;
- two distinct canonical targets fail;
- an unreadable target fails;
- the private Concept Brief shape carries term, definition, avoid, and mapping;
- the release eval catalog remains 24 fixtures, 8 categories × 3, and 12 smoke.

Tests use neutral concepts such as fulfillment and shipment. They validate resolver behavior and maintained boundaries, not whether a sentence happens to exist in source.

## Expected implementation scope

- `skills/dev-workflow/SKILL.md`
- `skills/dev-workflow/references/design-lenses.md`
- `skills/dev-workflow/references/concept-brief.md`
- new `skills/dev-workflow/references/ubiquitous-language.md`
- new `scripts/glossary-resolve.py`
- new product-neutral glossary fixtures and resolver behavior tests
- `tests/dev-workflow-concept.sh` only for private/public structure boundaries
- `tests/all.sh` to run the resolver behavior test

No controller, schema, installer, manifest, Doctor, or product repository file is in scope.

## Rollout and rollback

Implementation follows Red/Green: add resolver and boundary tests first, observe the discovery/loading failures, then add the smallest Router/reference/resolver changes. Existing glossary-free style tasks remain the compatibility baseline.

Rollback removes the Router route, private reference, resolver, and its tests together. Because the mechanism creates no persistent workflow state and writes no project glossary, rollback requires no data migration.

## Acceptance

The change is accepted when a semantics-dependent session can deterministically locate one project glossary, load only Slice-relevant sections, preserve explicit technical-to-domain mappings, and stop on missing or conflicting authority, while an unrelated style task incurs no glossary read and the main Router remains effectively flat.
