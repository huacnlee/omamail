# Contributing to Omamail

Issues are welcome, but when you can, send a pull request instead. A bug report asks somebody else to reproduce a problem, decide what it means and find the time to fix it; a pull request is the same information with the answer already in it, and concrete code often explains a problem faster than a long discussion. A pull request is still reviewed, and is not a promise that the change will be accepted.

Coding agents are why that is a reasonable thing to ask now. Point Codex,
Claude Code, or whatever you use at this checkout, describe what went wrong,
and let it read the code — the working agreements it needs are in
[AGENTS.md](AGENTS.md), which both of those read on their own.

Contributions written with AI are welcome, including pull requests whose code an agent wrote entirely. What matters is not who wrote the code but whether the change is necessary, focused and verified. You are its author either way: read the diff before you send it, and be able to explain any line in it.

## Write for people

Write issue reports, pull request titles and descriptions, reviews and discussion comments for human readers, including when an agent writes them. Keep them clear, concise and easy to understand without knowing the implementation. Lead with the problem or conclusion, explain why it matters, and make any requested action or decision clear.

Use everyday words and short sentences. Avoid unnecessary jargon and abbreviations; explain technical terms when they are needed. For example, say "show the remaining pictures as soon as all downloads finish" rather than "flush on queue drain".

Include the reasoning, important tradeoffs and evidence needed to understand the change or make a decision. Link to code, tests or logs for implementation details instead of walking through every function and file. Readers can explore those details themselves or with their agents; they should not have to do that to understand the main point. Keep required reproduction steps, verification results and security findings in the report.

## You found a bug

1. Reproduce it, and write down the smallest way to.
2. Fix it — yourself or with an agent — and add a test that fails without the
   fix.
3. Open a pull request whose body contains the reproduction. That is where the
   bug report lives now, next to the change that ends it.

**If you cannot fix it**, open a draft pull request that contains a failing
test and nothing else. A failing test is a bug report that cannot be
misunderstood, cannot go stale, and tells whoever picks it up when they are
done.

**A security fault is the exception.** Do not publish a working exploit in a
pull request. Report it privately first — GitHub's *Report a vulnerability*
button on the repository's Security tab — and send the fix afterwards, or with
it, described in terms of what it protects rather than what it opens.

## Before you write anything

- [AGENTS.md](AGENTS.md) is the working agreement: colours, layout, focus and
  keys, providers, secrets. Most of it exists because the obvious thing was
  tried and was wrong, and each rule says which. Read the section you are about
  to touch.
- [docs/SPEC.md](docs/SPEC.md) is what the app is meant to do,
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) how it is put together,
  [docs/KEYS.md](docs/KEYS.md) the key design — read that one before touching a
  binding.

## Scope: what Omamail accepts

Omamail's core product is substantially complete. Every feature added to it is carried by every person who uses it — in the interface they learn, the keys they remember, the start-up and memory they pay — and by whoever maintains it afterwards. Most contributions we take improve what Omamail already has. In order of preference:

- **Bug fixes**, in any provider and on any platform.
- **Performance**: faster start-up, sync, list and reader, less memory and idle CPU, smaller packages.
- **Refinements of existing behavior**: keyboard and focus, wording, loading, empty and error states, layout details, accessibility.
- **Completing an existing provider**: an action its API supports and the [capability model](docs/providers/README.md) already has a name for, but its adapter does not declare or implement yet.

These need no prior issue.

A new feature, a new provider or a substantial architecture change is accepted only when all of these hold:

- **The need is real and the existing workflow cannot meet it.** Say who needs it and what they do today instead.
- **It fits the product as it is**: the capability model, the key design ([docs/KEYS.md](docs/KEYS.md)), the visual language ([docs/DESIGN.md](docs/DESIGN.md)) and the security boundaries ([docs/SECURITY-BOUNDARIES.md](docs/SECURITY-BOUNDARIES.md)), with a complete design rather than the first few cases of a larger problem.
- **Its cost is stated**: new settings, keys and screens, dependencies, package size, start-up and the maintenance it asks for.
- **A maintainer agreed first.** Open an issue that answers the points above and tag @huacnlee or @klaudworks. A pull request that adds a feature without that agreement may be closed without a review of its code, however well it is written. Passing tests do not establish that a capability belongs in the product.

### What Omamail does not accept

- **Integrations beyond the [project boundary](#project-boundary)** — separate daemons, SDKs, automatic system-wide integrations, new kinds of programmatic access — unless a maintainer agreed to the design first.
- **Network requests, credentials or mail business logic (parsing, sync, sending) in the TSX.** They belong in `core/`, reached through `src/backend/client.ts`.
- **AI features that send mail, decide recipients without human approval or grant themselves permission.** AI proposals stay human-approved and go through the normal outbox ([AGENTS.md](AGENTS.md#security)).
- **A per-pull-request change to the visual language**, raw colors in features, or a second styled version of a control `src/ui` already has.
- **Options that serve one person's workflow**, and behavior that departs from the platform or from the key design without a design discussion.

Reviewers, people and agents alike, judge scope first: a pull request that adds a setting, a key, a provider, a backend method or a dependency is checked against this section before its implementation is reviewed.

## Project boundary

Omamail is one NSH app over one Rust mail library ([layout](#repository-layout)). Mail and calendar logic belongs in `core/`; presentation and interaction state belong in `src/`, which reaches the library only through `src/backend/client.ts`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

The same library also builds the standalone `omamail` CLI, whose `omamail serve` speaks the same JSON-RPC over stdio. Separate daemons, SDKs, and automatic system-wide integrations remain outside this boundary. The app changes desktop settings only when the person asks: on Linux, Settings > Default mail client registers the app for `mailto:` links and adds a managed block to Hyprland's bindings, and turning it off removes the block. Keep platform differences behind the native module and the platform code in `core/src/platform/`; do not branch feature code by operating system where a native interface can answer.

`omarchy/` holds only the Omarchy bar notice widget (`omarchy/notice/`), which opens or offers to install the app, and the release tooling. It runs no backend and reads no mail.

The CLI, `omamail serve` and the agent and MCP entry points are the existing programmatic interfaces; `core/backend-api.json` lists their methods. A new kind of access, with a different lifecycle or ownership model (for example one that drives the running app), needs its own design discussion first. Omarchy defines [IPC as the standard boundary for commands that communicate with the running shell][shell-ipc].

[shell-ipc]: https://github.com/omacom/omarchy/blob/quattro/docs/omarchy-shell.md#ipc

## Develop with NSH

Omamail is an [NSH](https://nsh.dev) app: the interface is TSX on NSH's native views, and its Rust lives in an NSH native module. If NSH is new to you, its [documentation](https://nsh.dev) covers components, styling, reactivity and testing.

### Repository layout

| Path | What it is |
|---|---|
| `App.tsx`, `nsh.json`, `theme.json` | The app's entry, its NSH manifest (version, dependencies, updater) and the first frame's theme |
| `src/features/` | One folder per feature, such as `mailbox`, `list`, `reader`, `compose`, `calendar`, `accounts`, `settings` and `assistant` |
| `src/shell/`, `src/keys/`, `src/app/` | Window regions and layout, the key map and commands, navigation and shared state |
| `src/ui/` | Theme tokens and the styled controls every feature builds from |
| `src/mail/` | Provider list clients over the backend API, and the message, compose and calendar rules the interface needs |
| `src/backend/client.ts` | The only way the TSX reaches the mail library |
| `ext/omamail-native/` | The NSH native module that links `core/` into the app |
| `core/` | The Rust mail library and the `omamail` CLI |
| `omarchy/` | The Omarchy bar notice widget (`omarchy/notice/`) and the release tooling; no mail panel |

### Run from source

Install Rust and the [NSH CLI](https://nsh.dev). The two check scripts also need Node 23.6 or newer, which runs them as TypeScript. Then, from the repository root:

```bash
nsh dev                               # run in this system's native host, with hot reload
nsh run                               # the development host (nsh run --target <t> for another)
nsh check                             # type check; writes the types the two scripts read
node scripts/check-keys.ts            # docs/KEYS.md matches src/keys/keymap.ts
node scripts/check-native-members.ts  # the preview guard lists every native export
nsh build                             # bundle the app
nsh test                              # the TSX tests, headless
```

TSX changes reload in place. Rust changes also need `cargo test` in `core/` (and in `ext/omamail-native` when you touch the native module). Changes under `omarchy/` need `omarchy/scripts/check.sh`, which uses `sh`, `bash`, `python3` and `shellcheck`.

### What a change must pass

The five commands from `nsh check` to `nsh test` above are the validation a change must pass: they have to be green on your machine before you open the pull request. CI runs the checks and tests too, but it is not a substitute for running them yourself.

Linux verification satisfies contributor and reviewer platform-testing requirements. Testing on macOS or Windows is optional; reviewers must not request it as a prerequisite or block a PR because those local or hands-on results are absent. Required automated CI still needs to pass, including its native platform jobs described in [Backend runtime](docs/BACKEND-RUNTIME.md#standalone-security-gates). Tests that need a real platform (`*-macos.test.tsx`, run with `nsh test <file> --target macos`) are optional evidence on the same terms. Report the platform actually tested without claiming verification on others.

Contributors are not required to test anything by hand. Use reproducible automated checks and generated visual evidence appropriate to the changed behavior. If verification is missing, the review comment must identify the specific behavior, expected result and automated test or evidence to add, so the contributor's agent can address it.

## How the change gets made

In this order, and none of the steps fold into each other:

1. **Implement it.** One change, finished — not a sketch with the hard half left for review to find. Keep the diff as small as the change allows. A refactor needed to correct the root cause is part of that scope: reproduce the fault, trace the wrong state to where it starts, move the callers and remove the paths it makes obsolete. Leave out unrelated refactors, cleanup and formatting. Do not put retries, swallowed errors or guards in place of understanding the fault; keep a defensive check when the constraint it protects is real.
2. **Verify the changed behavior.** Run the validation (`nsh check`, the two check scripts, `nsh build`, `nsh test`), confirm any bug regression fails against the unfixed behavior, and use automated interaction or integration checks where needed. Follow [testing standards](docs/TESTING.md) to decide whether to extend an existing test, add one or rely on existing coverage. Record results for the submitted revision; rerun affected checks after review fixes.
3. **Have a fresh agent review it.** Open a *new* agent — an empty context,
   nothing of the conversation that wrote the code — hand it the diff and
   `AGENTS.md`, and ask it to find what is wrong. The agent that wrote a patch
   is the worst reviewer of it: it already believes the reasoning, so it reads
   the code it meant to write. Fix what the review finds, or write down why it
   is not a fault.
4. **Then open the pull request.**

## Tests

A test earns its place by catching a meaningful failure, not by accompanying every changed line. Read [Testing standards](docs/TESTING.md) before adding, changing or reviewing tests: it defines useful assertions, appropriate test boundaries and when to consolidate or remove coverage. Bug fixes need a regression that fails on the unfixed behavior; extending an existing test is preferred when it covers the same scenario. Documentation-only changes and low-risk mechanical edits do not need invented behavioral tests.

| What you changed | Where the test goes |
|------------------|---------------------|
| Rust rules or process/CLI behavior | Module tests in `core/src/` or integration tests in `core/tests/*.rs`, run by Cargo |
| Parsing, formatting, or a decision rule in TypeScript | `*.test.ts` beside the module in `src/`, run by `nsh test` |
| Focus, key routing, layout, or a component's behavior | `*.test.tsx` beside the component, run headless by `nsh test`; `*-macos.test.tsx` when it needs the real platform (`nsh test <file> --target macos`) |
| The native module (`ext/omamail-native`) | Module tests in its `src/`, run by `cargo test` there |
| The Omarchy notice widget or release tooling | `omarchy/tests/`, run by `omarchy/scripts/check.sh` |
| A rule a script can enforce — the key table, the native module's members | `scripts/check-keys.ts`, `scripts/check-native-members.ts`, run after `nsh check` |

Verify that the runner discovers the new test, or register it in `omarchy/scripts/check.sh` or CI in the same commit. Assert the fault, not the spelling of the fix: for a bug regression, run it against the old behavior and report the observed failure in the pull request. Coverage counts and source-text matches do not establish behavioral correctness.

## If you touched the interface

- Follow the **omarchy-style** skill's guidance — Omamail is an Omarchy
  application before it is a mail client, and its look is not a matter of taste
  per pull request. If your agent does not carry that skill, take the existing
  components as the specification and change nothing about the visual language
  that the change did not require. [AGENTS.md's UI section](AGENTS.md#ui)
  gives the same rules where they are specific to this
  codebase.
- **Automate verification of the changed interaction.** Exercise the applicable mouse, keyboard, focus and state transitions with `nsh/test` component or whole-app tests, headless or with `--target macos` where the platform matters. Use generated captures to inspect layout in the relevant light/dark themes and compact/wide sizes. Component harnesses using production components are valid evidence for the behavior they exercise; request broader integration coverage only for a concrete gap they leave. Hands-on testing is optional.
- **Every UI change requires clear, detailed visual evidence.** Attach labeled before-and-after screenshots of every changed view and relevant state, captured at matching window dimensions, theme, and scale. Explain what changed and identify the platforms, themes, and sizes tested. Screenshots must be legible enough to evaluate the actual layout, labels, and states; update them whenever the UI changes.
- **Multi-stage or stateful workflows also require a detailed screen recording, including bug fixes to existing workflows.** Show the complete path from entry to result, including the relevant keyboard and mouse interactions and loading, empty, error, cancellation, or recovery states. Show observable side effects and retry invariants rather than only the final status: for an invitation-calendar change, record invitation import, update of the same existing event, and a failed save followed by calendar-only retry, with evidence that retry sends no second RSVP. Add steps or timestamps and expected results so maintainers can assess the interaction without installing or running the app. Screenshots alone are not sufficient for these changes.
- Identify the capture's source (the app or a component/test fixture), platform, commit, theme, dimensions and scale. For a fixture with a preview backend (`usePreviewBackend` in `src/backend/client.ts`), say so explicitly and that no real backend or provider ran. Label synthetic component recordings and any fixture-only controls or side-effect counters; distinguish UI-flow evidence from real backend/provider verification. Automated screenshots and recordings are acceptable. Refresh affected recordings after interaction changes and verify uploaded attachments are accessible and decodable before requesting review or re-review.
- Use synthetic or redacted data in screenshots and recordings. Upload the evidence as PR attachments rather than committing it to the repository. Visual evidence complements regression tests; neither requires a contributor to operate the app by hand.

## The pull request

This document is the source of truth for commit and pull request guidelines. Read it before committing or creating, updating, reviewing, or requesting review of a pull request, including review follow-ups.

Keep runtime assets, source, tests and maintained documentation in the tree, and planning notes outside it. Tracked files must stay under 128 KiB. Markdown prose uses one source line per paragraph.

**One change per pull request.** A refactor travelling with a bug fix makes the
fix impossible to review and impossible to revert on its own.

**The title is the commit message.** Merges here are squashes, so the title you
write becomes the line in `git log` with `(#123)` appended, and it is read by
people looking for when something changed. Name the area first, then say what
changed as an imperative sentence:

```
<area>: <What the change does>
```

- **The area** is the part of Omamail the change is about, in lower case:
  - a feature by its folder in `src/features/`, such as `mailbox`, `list`, `reader`, `compose`, `calendar`, `accounts`, `settings`, `assistant`, `analytics`;
  - another part of the app, such as `shell`, `keys`, `ui`, `notifications`, `app-menu`, `mail-client`;
  - a provider: `gmail`, `imap`, `jmap`, `m365`, `outlook`, `hey`;
  - the backend outside one provider: `core`, `cli`, `native` for `ext/omamail-native`;
  - repository work: `ai`, `docs`, `website`, `omarchy`, `release`, `ci`, `build`, `deps`, `test`.

  Name one area only, never several separated by commas. When a change spans several, name the part it is mostly about: a Gmail fix that also adjusts the list it feeds is `gmail`; a release-flow change with a README tweak is `release`.
- **The sentence** starts with a capital letter, uses the imperative mood, has no trailing period and fits in about 72 characters with its area. Use `Fix` for a bug and `Add` for something new, otherwise the accurate verb. Say what is different for the person using Omamail (or, for repository work, for the maintainer), not which files moved.
- **No conventional prefixes** (`fix:`, `feat:`, `chore:`).
- **The commit body** (optional for small changes) explains why, wrapped at 72 columns: the problem, the approach and what it costs.

These rules apply to individual commit subjects too.

```
reader: Lay out a body picture with no size at its own size
gmail: Keep the optimistic archive on screen until the queue settles
imap: Fix archiving on servers that do not report the requested folder
compose: Add an action to save an attachment
release: Publish lower-case archive names
```

Not `fix imap bug`, not `Update imap.ts`, not `imap, list: Fix archive`.

Reconcile the title and description with the complete final diff whenever scope changes. Describe shipped behavior, architectural reasons and verification actually performed.

**The body is prose, with headings that reviewers and a script look for.** Say what
was wrong and why this is the fix; a paragraph of reasoning is worth more than
a bulleted diff summary, and the surprising part is the part to spend words on.
Then the headings, spelled exactly: `## Verification` always; `## Release Notes` when a user can see the change; `## Backend API` and `## Breaking Changes` when an interface other programs rely on changes ([below](#describe-interface-changes-other-programs-rely-on)). For example:

````markdown
## Verification

Validation green. `core/tests/message_charset.rs` covers the 8-bit body
with an accent in it, and fails with the change reverted. An automated rendering
fixture confirms the French subject displays correctly.

## Release Notes

- Accented characters in message bodies no longer render as mojibake.
````

`## Verification` names the commands you ran and what they said. Measured, not
inferred: "should work" is not verification, and neither is a test you did not
watch fail. Four things belong in it, and a reviewer will ask for any that is
missing:

- The validation (`nsh check`, the two check scripts, `nsh build`, `nsh test`), and that it was green on the commit you are sending.
- For a bug fix, the new or extended regression and its observed failure against the unfixed behavior. Otherwise, name the applicable existing checks; do not add a test merely to fill this item.
- The relevant automated behavior checks and visual evidence, with provenance required under [If you touched the interface](#if-you-touched-the-interface).
- That a fresh agent reviewed the diff, and what it found. "Nothing" is an
  answer; not having asked is not.

`## Release Notes` is lifted verbatim by `omarchy/scripts/release-notes.sh` into the
GitHub release for the version that ships it — the heading is matched exactly,
so spell it that way. Write the bullets for somebody reading a changelog, in
terms of their mail, not the code: what they could not do before and can now.
Leave the section out only when nothing a user can see changed — a test, a
document, an internal rename.

### Describe interface changes other programs rely on

A pull request that adds, changes or removes a JSON-RPC method or its parameters (the inventory is `core/backend-api.json`), a CLI command or flag, a JSON-RPC notification (such as `mail.updated`), a persisted settings key, or a file the app reads from its state directories lists it in the description under `## Backend API`. Group the items by area, give each the shape a reader would see in [docs/BACKEND.md](docs/BACKEND.md) and say in one line what it is for; a name alone is not enough. The reviewer should be able to judge the interface from the description without reading the diff.

Changes to existing items go under `## Breaking Changes` with a `diff` block of the old and new use, even when the old form still works. Installed copies update in place and keep their accounts, drafts, outbox and settings, so keep reading what earlier releases wrote and describe any migration in the pull request.

### Performance claims are measured

A performance change, or any change that claims to make Omamail faster or lighter, includes before and after numbers in `## Verification`, with how they were taken: the build, the platform, the data (synthetic, or how many accounts and messages), the number of runs and whether the figure is a median. Compare like with like: the same machine, the same data and the same release mode. A number you did not measure is not evidence, and neither is a CPU-only benchmark offered as end-to-end speed. Budgets and bounded-work assertions in tests follow [Testing standards](docs/TESTING.md).

## Review

Draft pull requests are not reviewed or approved. The failing-test-only draft described above is a way to preserve a reproducible report; mark a completed change ready for review when it has the required implementation and evidence.

Review existing-functionality bug fixes, small fixes, wording corrections, and performance improvements first. A reviewer may approve a reasonable, focused, low-risk change that preserves product intent once the current diff and discussion have been checked, the relevant tests and required checks pass on the latest revision, and the affected security boundaries satisfy [AGENTS.md](AGENTS.md). Missing verification must be reported, not inferred from an earlier green commit.

Judge product and interaction design independently of implementation quality: necessity, fit with existing workflows, discoverability, keyboard/focus behavior, defaults, and relevant loading, empty, error and cancellation states. Consider simpler alternatives and interface or maintenance cost when they affect the recommendation. Correctness, tests, performance and affected security boundaries remain requirements; passing checks alone does not justify expanding the product.

Routine improvements within existing functionality do not need a separate product-direction decision. This includes focused bug fixes, small workflow refinements, wording, performance, text selection/copy, focus recovery and minor layout or spacing tradeoffs. Several reasonable implementation or UI choices do not by themselves make a change fundamental. Review the actual behavior, conflicts, regressions and applicable evidence before recommending approval; identify concrete gaps in automated or visual evidence rather than demanding hands-on testing.

New features, new providers, substantial architecture changes and integrations beyond the project boundary need a maintainer's agreement first, as [Scope](#scope-what-omamail-accepts) describes; either @huacnlee or @klaudworks may give it. When a pull request arrives without it, ask the focused decision question instead of reviewing the code. Resolve explicit maintainer objections before proceeding. Scope acceptance never waives correctness, security or the verification requirements above.

Keep review summaries easy to act on, using **Status → Summary → Findings → Next step**. State whether this is a request for missing information or a completed review. Explain the user-visible change, who benefits and the recommendation, then give the actual findings in plain language. The next step names who should act, what they should do and what result or evidence to report. Prefer a short paragraph or a few bullets; group related requests and link evidence when it helps resolve a finding. Omit passed CI/check summaries already visible in the PR. Keep detailed investigation in logs or linked code rather than repeating file inventories, every reviewed criterion, speculative alternatives or caveats that do not affect the decision. State the affected security result as required by [AGENTS.md](AGENTS.md#security), and retain limitations that materially affect the recommendation. These priorities also apply when recommending deferral or skipping a review.

Make missing-verification requests actionable by the contributor's agent: name the scenario, the observable assertion or capture needed and where the result should be reported. For example, ask for an automated selection → copy → Escape regression that asserts clipboard contents and restored focus, rather than asking someone to test the app manually. Inspect existing coverage first and request only the uncovered behavior.

An approval is not permission to merge: maintainers make the final merge decision, and automated reviewers must never merge.

Answer a review comment by changing the code or by saying why the change would
be wrong, and re-run the validation after every round — a fix made under
review is a change like any other. Both answers are useful; silence and a
force-push are not.

## Releasing

A release is one command, run on a clean `main` that matches `origin/main`:

```bash
omarchy/scripts/publish.sh 0.13.0
```

The command requires a clean main synchronized with origin and an authenticated `gh`. It creates `release/0.13.0`, sets the version in `nsh.json` (raising its `build`), `core/Cargo.toml`, both `Cargo.lock` files and the plugin's `manifest.json`, pushes that branch and opens one PR. Without a version, it increments the patch version. It never pushes main or creates a tag locally.

The branch push triggers **Release** (`.github/workflows/release.yml`):

1. `nsh package` builds the app on macOS (Apple silicon, ad hoc signed), Linux (x86_64 and arm64) and Windows (x86_64), with the shipped Google client compiled in. Each package is unpacked, checked, installed with the root `install.sh` or `install.ps1` (their downloads served from the run), and uninstalled again.
2. `nsh package --target ios` and `--target android --abi arm64-v8a` build the phones' packages with the shipped Google client: `omamail-<version>-ios-arm64.ipa` and `omamail-<version>-android-arm64.apk`. With the release environment's mobile secrets (below) they are signed: the `.ipa` ad hoc, installable on the devices its provisioning profile lists. Without them they are still published: the `.ipa` holds the app unsigned, for whoever installs it to sign, and the `.apk` is signed with the debug key. Each is checked for its app id, version, signature when signed, and Google client.
3. The release notes are collected from the merged PRs' `## Release Notes` sections. `nsh update-manifest` writes `latest.json` from the desktop archives only and signs it with the `NSH_UPDATE_KEY` secret; installed apps refuse a manifest that does not match `nsh.json`'s `updater.publicKey`. The in-app updater is desktop only: the phone packages are release assets and in `SHA256SUMS`, never in `latest.json`.
4. `omarchy/scripts/release.py verify` checks the exact asset set (the mobile packages included), `SHA256SUMS`, the manifest (exactly the desktop platforms) and its signature. CI then tags `v0.13.0`, creates a draft release, downloads and verifies it, publishes it, and verifies the public downloads again.
5. CI starts **Pages**, which serves the website's installers. Pages redeploys only once the latest release has the NSH archives, so merging installer changes never leaves the site's install commands pointing at a release they cannot install.

Merge the release PR once it has published and its checks pass. If it is merged earlier, the run still publishes when the merged PR's head is the run's revision; a release branch that moved, or was deleted without that merge, refuses to publish and names the revision to push it back at before re-running the failed jobs.

- Keep main's ruleset active without an always-on bypass. Every update, including a release, goes through a PR.
- Never tag by hand or delete an existing release tag to reuse its version. If publication fails after the tag was pushed, inspect the tag, draft or release, then publish a new version.
- To prove a change to the release pipeline before merging it, run **Release** by hand on its branch with `dry_run` (the default): it builds, signs and verifies everything, keeps the assets as the run's artifact, and tags and publishes nothing. A dry run builds and verifies the phone packages as a release would, signed or not.
- The update key is the one thing that cannot be replaced. Its secret half is kept offline by the maintainer and as the `NSH_UPDATE_KEY` secret; a new key means every installed copy refuses updates until reinstalled.
- `NSH_UPDATE_KEY` is a secret of the `release` environment, whose deployment branches are limited to `release/**`, so a workflow edited on another branch cannot read it. Dry runs therefore run on a `release/**` branch. `RELEASE_TOKEN`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are repository secrets.
- `RELEASE_TOKEN` needs contents write (tags, releases and generated notes) and actions write (starting Pages).
- The mobile signing secrets are optional and belong to the `release` environment, beside `NSH_UPDATE_KEY`. Set all three of a platform's or none: a partial set fails the release. A debug-signed `.apk` cannot update one signed with the release key in place, so once the Android secrets are set, keep them. Binary values are base64 on one line (`base64 -i file | tr -d '\n'`):
  - `IOS_CERTIFICATE_P12`: an Apple Distribution certificate with its private key, exported from Keychain Access as `.p12`; `IOS_CERTIFICATE_PASSWORD` is the password it was exported with. It must hold exactly one code signing identity.
  - `IOS_PROVISIONING_PROFILE`: an Ad Hoc distribution profile (`.mobileprovision`) for `dev.huacnlee.omamail`, made from that certificate. The `.ipa` installs only on the devices the profile lists; regenerate the profile and the secret when devices are added or it expires.
  - `ANDROID_KEYSTORE`: the release keystore (`keytool -genkeypair -keystore omamail-release.p12 -storetype PKCS12 -alias omamail -keyalg RSA -keysize 4096 -validity 10000`); `ANDROID_KEYSTORE_PASSWORD` its password, which `nsh package` also uses for the key, so the key's password must be the same; `ANDROID_KEY_ALIAS` the key's alias. Android refuses an update signed by another key, so keep the keystore and its password offline as well: losing them means users must uninstall to install a new key's build.
