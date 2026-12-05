# Release checklist (0.1 pre-release)

Only the VS Code extension is released (every workspace package is private). Steps marked **owner**
need your accounts or your Claude Code login; the rest can be done by anyone.

## 1. Before you start (owner)

- [x] **Claude Code live test**, once, on a machine with `claude` signed in (spends a few tokens):
      `AB_LIVE=1 pnpm vitest run --project @agent-bridge/adapter-claude-code live`
      (`AB_CLAUDE_PATH=/path/to/claude` to pick a specific CLI). Note the result in `docs/PROGRESS.md`.
- [ ] **Marketplace publisher**: create it at https://marketplace.visualstudio.com/manage and an Azure
      DevOps personal access token with the _Marketplace → Manage_ scope (kept by you, never committed).
- [x] **Public repository**: create it and push the branch that has the release work
      (`git remote add origin <url>`, `git push -u origin HEAD`), then merge it into `main`.

## 2. Manifest (`packages/vscode-extension/package.json`)

- [ ] `"publisher"`: replace the placeholder `agent-bridge` with your publisher id. The extension id
      becomes `<publisher>.agent-bridge` (`scripts/build.mjs` renames the package to `agent-bridge`).
- [x] Add `"repository": { "type": "git", "url": "<public repo url>" }` (plus `"homepage"` and
      `"bugs"` if you want them on the Marketplace page).
- [x] `packages/vscode-extension/scripts/package.mjs`: drop `--allow-missing-repository` from the
      `vsce package` arguments, and its comment about the missing repository field.
- [ ] Update `packages/vscode-extension/AGENTS.md` and `docs/PROGRESS.md`, which still call the
      publisher a placeholder.

## 3. Version and changelog

- [x] `pnpm changeset status`: should list `@agent-bridge/vscode-extension` (pending: one minor and
      patches, so `0.0.0` → `0.1.0`). Odd minor versions are the pre-release channel.
- [x] `pnpm changeset version`: bumps the version, writes `packages/vscode-extension/CHANGELOG.md`,
      deletes the consumed `.changeset/*.md`. Read the changelog; edit wording if needed. (`format` is
      `false` in `.changeset/config.json`: its Biome call is broken, so run `pnpm format` afterwards.)
- [x] Optional: copy `CHANGELOG.md` into `out/` in `scripts/build.mjs` (next to `README.md`) so the
      Marketplace shows a Changelog tab.

## 4. Verify

- [x] `pnpm install --frozen-lockfile && pnpm check`
- [x] `pnpm test:e2e` and `pnpm test:vscode`
- [ ] `pnpm package:vsix -- --pre-release` → `packages/vscode-extension/agent-bridge.vsix`
- [ ] Install that `.vsix` in a clean VS Code profile (**Extensions: Install from VSIX…**), open a
      trusted folder, **Agent Bridge: Start**, pair a real phone over Tailscale, and run one Claude
      Code turn that asks for a permission. If you use an ACP agent, add it to `agentBridge.acpAgents`
      in user settings and run one turn with it too.

## 5. Publish (owner)

- [ ] Log in once: `pnpm --filter @agent-bridge/vscode-extension exec vsce login <publisher>` (it asks
      for the token; never put it in a file or the repo).
- [ ] Publish the tested file (it already carries the pre-release flag):
      `pnpm --filter @agent-bridge/vscode-extension exec vsce publish --packagePath agent-bridge.vsix`
- [ ] Commit the version bump and changelog, tag `v0.1.0`, push the tag
      (`git tag v0.1.0 && git push origin v0.1.0`). The **Release** workflow
      (`.github/workflows/release.yml`) checks that the tag matches the extension version, runs
      `pnpm check` and the VS Code tests, builds the `.vsix` (pre-release for odd minor versions), and
      publishes a GitHub Release with the `.vsix`, its `.sha256` file and the changelog section as
      notes. Check it at https://github.com/dhachanamoorthy/agent-bridge/releases.
- [ ] Mark the 0.1 release done in `docs/PROGRESS.md`.

Open VSX is not part of 0.1 (post-0.1 in `docs/PROGRESS.md`).
