# Project Ubiquitous Language

Use this protocol only when the Current Slice depends on a business object, business state/type/lifecycle, an API field's domain meaning, or a cross-client/service/repository contract. Pure style, spacing, layout, and equivalent-asset work does not load a glossary.

## Declare one authority

An applicable `AGENTS.md` or explicitly loaded project knowledge entry declares:

```text
Ubiquitous Language: <path>
```

Relative paths resolve from the declaring entry. Multi-repository work passes every applicable entry and requires all declarations to canonicalize to the same locally readable file. Repositories keep only the declaration and loading condition; do not copy glossary definitions.

## Discover, then load narrowly

Run from the loaded plugin root:

```bash
python3 <plugin-root>/scripts/glossary-resolve.py discover \
  --repo <repository-root> --scope <current-slice-path> \
  [--entry <other-project-entry> ...]
```

`discover` returns one canonical source and its Markdown heading index, never section bodies. Choose headings related to the Current Slice's business nouns, states, and fields, then load exact sections:

```bash
python3 <plugin-root>/scripts/glossary-resolve.py load \
  --source <canonical-source> --section <exact-heading> [--section <exact-heading> ...]
```

Do not load the whole glossary when no relevant heading can be selected without guessing. Report the searched concepts and stop the semantics-dependent work.

## Carry Slice language

Carry only selected terms in conversation or the existing Concept Brief:

```text
Ubiquitous language:
  source: <canonical path + selected headings>
  terms:
    - term:
      definition:
      avoid:
      maps: <technical field> -> <domain concept>
```

## Apply authority

Use meanings in this order:

1. explicit user decision in the current turn;
2. unique project glossary;
3. confirmed API contract;
4. current code and behavior tests.

Code and tests are implementation evidence; they do not redefine a higher confirmed domain meaning. Different words across layers are valid only when the mapping is explicit and behavior remains consistent.

On disagreement, report:

```text
Semantic conflict:
  term:
  authorities and meanings:
  dependent Current Slice behavior:
  conceptual owner decision needed:
```

Stop only work that depends on the unresolved meaning. Do not choose the convenient field, merge concepts, invent an alias, silently prefer the API, or broaden the glossary read. Independent work may continue only when it cannot pre-decide or obscure the conflict.

## Resolver stops

- `glossary-declaration-missing`: no applicable authority was declared.
- `glossary-authority-conflict`: applicable declarations point to different canonical files.
- `glossary-target-unavailable`: the declared local file cannot be read.
- `glossary-input-invalid`: repository, scope, or explicit knowledge entry is invalid.
- `glossary-section-missing`: an exact section is absent or ambiguous.
