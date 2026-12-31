# For agents

**This repository is public.** Every push is public for good: deleting a branch does not hide its commits. That covers code, comments, test data, docs, commit messages, branch names and pull requests.

Never write here:

- names, handles or habits of other people
- the owner's schedule, home, travel, computers, accounts or local paths
- details, weaknesses or plans of private projects
- legal or money worries
- how to abuse a weakness that is not fixed yet
- keys, room codes, room links or private addresses
- titles from a personal library, or personal logos

Selecta itself and its website are not private. Their design, features, structure and plans belong here. Write them without the list above: "a second computer", not whose it is or where it stands.

Private notes belong outside this repository, in the owner's private notes. If you do not know where, ask. Do not commit them here "for now".

## Interface design

Use solid colors throughout the app, website, prototypes and link previews. No gradients and no glows. The one exception is the light that runs round the edge of a playing deck’s Play button. Corners stay small, 2 to 4 px. Keep the logo's four colors distinct. Use spacing, contrast, borders and type to separate controls and show state.

## Before a push

1. Once per clone: `node Scripts/check-private.mjs --install`. Every push is then checked, old commits included. The same check runs in `npm run check` and on GitHub.
2. Local branches can carry private text in old commits. Publish one as a single clean commit: `node Scripts/publish-branch.mjs <branch> --to <name> --message "..."`. It prints the push. `--push` runs it.
3. Never skip the check with `--no-verify`. If it is wrong, narrow the rule in `Scripts/check-private.mjs`.

The owner's own words to refuse go in `~/.selecta-private-words.txt`, never in this repository.

Building and testing: [docs/BUILD.md](docs/BUILD.md).
