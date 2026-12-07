# Agent instructions

## Commit messages: no AI attribution

**Never add AI attribution, `Co-Authored-By` trailers, or "Generated with..." lines to commit messages unless the repository owner explicitly requests them in that same request.**

Concretely, do not add any of these to commit messages, amend commits, merge commits, or pull request bodies:

- A `Co-Authored-By:` trailer naming an AI tool or assistant (for example `Co-Authored-By: Codebuff <noreply@codebuff.com>`)
- `Generated with ...`, `Made with ...`, `Created with ...` lines
- Robot/emoji signature lines or "🤖" credit footers
- Any other line crediting an AI assistant as an author, co-author, or contributor

Credit only human authors. A human `Co-Authored-By:` trailer is allowed when that person genuinely co-authored the change; it must be a real person, not a tool.

### Why

GitHub resolves `Co-Authored-By: Codebuff <noreply@codebuff.com>` to the `codebuff-team` account and displays it beside the author on the repository page and on commit entries, attributing work to a tool rather than to its author.

### Scope

This applies to every branch in this repository and to any Git operation performed on its behalf. If AI attribution is wanted, the owner must ask for it explicitly each time.

Existing commits are not to be rewritten to remove past attribution; this rule governs new commits only.
