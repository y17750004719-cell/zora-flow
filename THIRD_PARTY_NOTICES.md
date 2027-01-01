# Third-party notices

## stablyai/orca

Source: https://github.com/stablyai/orca at commits `d79403dedae6ee17b958047988d00097d151de15` and `77cb0af3`

The external generated-image file reader adapts `src/main/avatar-generation/avatar-image-file-read.ts` at `8fd66e86804ae095233ce242b862ba7765db1636` to `apps/server/src/agent/external-generated-image-ingestor.ts`.
The Codex image events adapt `src/main/codex/structured/items/codex-image-item-translation.ts` and `codex-unfinished-item-body.ts` at the same commit to `apps/server/src/agent/runners/codex/native-image-events.ts`.

The Antigravity session isolation and image capture adapt `antigravity-session-store-hooks.ts`, `acp-tool-images.ts`, and `antigravity-avatar-conversation-containment.ts` at `acd1a24e05287915a7cc3c5ffe336f4fda4c8603` to `apps/server/src/agent/runners/acp/native-images.ts` and `index.ts`.

The live turn activity line and ACP text extraction also adapt `NativeChatTurnActivityLine.tsx` and `acp-tool-timeline.ts` at `a4f86ffa47b83fbfdd602fe8a5c4eef880cb02c7`.

Web search event normalization and rendering adapt Orca at `4182feee1eec6adb631e6157673b8d93bd1b4c80` (MIT, Copyright (c) 2026 Lovecast Inc.) in `apps/server/src/agent/runners/web-search-events.ts`, `codex/event-mapper.ts`, `acp/event-mapper.ts`, and `apps/web/src/components/chat/{utils.ts,native-chat-tool-summary.ts,native-chat-tool-line.tsx,tool-output-renderer.tsx}`.

Includes adapted implementations for managed account directories, staged account login/deduplication (`staged-account-login.ts`, `login-manager.ts`), inline sign-in row (`account-sign-in-row.tsx`), rate-limit reset countdown & Antigravity multi-pool aggregation (`reset-countdown.ts`, `use-reset-countdown-clock.ts`, `antigravity-pools.ts`), and workspace quota status bar & account quick-switch popover (`workspace-quota-status-bar.tsx`, `status-bar-provider-chip.tsx`, `provider-quick-switch-popover.tsx`).

The unified quota roster, percentage options, provider identity/details and account submenus also adapt Orca’s `StatusBarUsageArea`, `StatusBarUsageMenuPanel`, `UsageRosterPanel`, `UsageRosterRowSummary`, `usage-roster-metrics`, `UsageOptionsMenu`, `ProviderDetailsMenu`, `provider-usage-panel`, `PrepaidBalanceDetails`, `ProviderIdentityCard`, `AccountSwitchList`, `AccountSwitchRowItem` and Codex/Claude/Antigravity switcher menus at `77cb0af3e8aed70aa1cc823c63283e9c7c4056be`.

The chat picker adapts Orca at `778b35d9b50d918daab540ca0b235fb0d7dfa11c`:

- `NativeChatEffortControl` and `native-chat-effort-levels` → `chat/effort-levels.ts`
- `NativeChatEffortSlider` → `chat/unified-effort-slider.tsx`
- `AgentPickerAgentRail` and `AgentPickerRailTab` → `chat/unified-agent-rail.tsx`
- `AgentPickerModelRow`, `AgentLaunchSetupSearchInput`, and `NativeChatSessionOptionPickerTrigger` → `agent-model-selector.tsx`

The question card and receipt adapt `NativeChatQuestionCard`, `native-chat-ask-card-rules`, `native-chat-question-option-label`, `NativeChatAwaitingInputRow`, and `NativeChatResolutionReceipt` from Orca at `01a1c30f7c14377447543bff090d305c3462111c` → `apps/web/src/components/chat/native-chat-question-card.tsx` and `native-chat-question-receipt.tsx`. The Codex user input bridge adapts `codex-structured-prompt-items` and `codex-structured-prompt-replies` at the same commit → `apps/server/src/agent/runners/codex/request-user-input.ts`.

MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Chat transcript, activity timeline, composer, queue tray, and pickers

These components adapt stablyai/orca at commit `6c9fe0e25c2c713227f306b6ad7144f63213c12c` under the MIT License, Copyright (c) 2026 Lovecast Inc. File mapping:

- `native-chat.css` → `apps/web/src/styles/native-chat.css`
- `NativeChatReasoningRow`, `NativeChatToolLine`, and `summarizeToolRun` → `apps/web/src/components/chat/native-chat-reasoning-row.tsx`, `native-chat-tool-line.tsx`, and `native-chat-tool-summary.ts`
- `NativeChatTurnStatus`, `NativeChatTurnActivityLine`, and `NativeChatJumpToLatest` → `apps/web/src/components/chat/native-chat-turn-status.tsx`, `native-chat-turn-activity-line.tsx`, and `native-chat-jump-to-latest.tsx`
- `NativeChatNoticeRow`, `NativeChatMessageActions`, `NativeChatSelectionQuote`, `NativeChatReplyStrip`, `NativeChatQueueTray`, and `NativeChatPickerPopover` → the matching modules under `apps/web/src/components/chat/`
- Transcript integration and composer/picker placement → `apps/web/src/components/chat/assistant-activity.tsx`, `chat-message.tsx`, `message-thread.tsx`, `chat-sidebar-panel.tsx`, `chat-input.tsx`, `canvas-image-picker.tsx`, and `skill-command-picker.tsx`.

## Provider brand artwork

Claude, DeepSeek, Cursor, GitHub Copilot, MiniMax, and X icons are from [Simple Icons](https://github.com/simple-icons/simple-icons), licensed under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The OpenAI icon is the historical Simple Icons artwork obtained from [IconsDB](https://iconsdb.app/icon/simple-icons/openai). The Antigravity icon is from [Google Antigravity press assets](https://antigravity.google/assets/image/brand/antigravity-icon__full-color.svg). Brand names and marks remain the property of their respective owners.

## Bot soul and memory design

The following implementations adapt design and behavior from stablyai/orca at
commit `01a1c30f7c14377447543bff090d305c3462111c` (MIT, Copyright (c) 2026
Lovecast Inc.). The MIT license text appears above. Source-to-target mapping:

- `src/main/bots/soul-memory/bot-memory-ops.ts` and `bot-memory-tidy-up-ops-prompt.ts` → `apps/server/src/features/bot/bot-tidy-up-ops.ts`.
- `bot-memory-tidy-up-draft.ts` and `bot-memory-tidy-up-apply.ts` → `apps/server/src/features/bot/bot-tidy-up-service.ts`.
- `bot-memory-history.ts` and `bot-memory-record.ts` → `apps/server/src/features/bot/bot-history-store.ts`.
- `bot-memory-editor-save.ts` → `apps/server/src/features/bot/bot-path-guard.ts`.
- `bot-turn-memory-receipt.ts` → `apps/web/src/components/chat/native-chat-memory-pill.tsx`.
- `src/renderer/src/components/bots/soul-memory/BotTidyUpReview.tsx` and `use-bot-tidy-up.ts` → `apps/web/src/components/bot/bot-tidy-up-review-dialog.tsx`.
- `src/renderer/src/components/bots/settings-view/BotMemoryTopicFiles.tsx` → `apps/web/src/components/bot/bot-topic-files-panel.tsx`.
- `use-bot-picture-paste.ts` → `apps/web/src/components/bot/bot-identity-panel.tsx`.
- `BotSettingsView.tsx` → `apps/web/src/hooks/use-bot-workspace.ts` and `apps/web/src/components/chat/bot-quick-drawer.tsx`.

The Zora assistant settings rows, inline identity editor and subpage composition adapt `BotSettingsRows.tsx`, `BotNameInlineEdit.tsx`, and `BotSettingsSubpage.tsx` from stablyai/orca at commit `01a1c30f7c14377447543bff090d305c3462111c`, MIT License, Copyright (c) 2026 Lovecast Inc. The topic files panel also adapts `BotMemoryTopicFiles.tsx` from that commit.

The memory and soul panels adapt `BotMemoryList.tsx` and `BotSoulEditor.tsx` from stablyai/orca at commit `01a1c30f7c14377447543bff090d305c3462111c`, MIT License, Copyright (c) 2026 Lovecast Inc.

## node-cross-spawn

Windows command escaping in `apps/server/src/agent/cli-resolver.ts` is adapted from node-cross-spawn v7.0.6.

The MIT License (MIT)

Copyright (c) 2018 Made With MOXY Lda <hello@moxy.studio>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

The Codex and ACP event mappers and native chat tool summary and tool line also adapt stablyai/orca at `4182feee1eec6adb631e6157673b8d93bd1b4c80` (MIT, Copyright (c) 2026 Lovecast Inc.).

## OpenPencil and Noto Sans SC

The server uses [@open-pencil/core 0.19.0](https://github.com/open-pencil/open-pencil)
under the MIT license. Its bundled `@open-pencil/canvaskit` runtime is distributed
under the BSD-3-Clause license. The unmodified `elkjs@0.12.2` dynamic dependency
is offered under EPL-2.0 OR GPL-3.0-or-later and used under EPL-2.0.
`jszip@3.10.2` is offered under MIT OR GPL-3.0-or-later and used under MIT.

- OpenPencil v0.19.0, commit `67542b8ea4c1311acab0dc5c2ff3a8d8a0c34294`, is licensed under MIT. The original license is distributed as `integrations/open-pencil/dist/LICENSE`. [OpenPencil source](https://github.com/open-pencil/open-pencil/tree/v0.19.0)
- Noto Sans SC 2.004 is licensed under SIL Open Font License 1.1. Copyright 2014–2021 Adobe, with Reserved Font Name “Source”. The original license is distributed as `integrations/open-pencil/dist/NotoSansSC-OFL.txt`. [Noto CJK Sans2.004](https://github.com/notofonts/noto-cjk/tree/Sans2.004)

## Atelier Canvas and PhotoCraft

- [Atelier Canvas](https://github.com/zhengxinlan1995-code/Atelier-Canvas/tree/d9829ef4e2ed53156291a00aeaf2c992cd314012) supplies the prebuilt web shell and local editor bridge. The MIT license is preserved in `integrations/photocraft/LICENSE-ATELIER` and in the bundle.
- [PhotoCraft v0.20.2](https://github.com/storytold/photocraft/tree/7c12f647150f8e7b2e07718f7993b1fcaa57fefe) supplies the editor engine under MIT OR Apache-2.0. The archive includes the original `LICENSE-MIT`, `LICENSE-APACHE`, `NOTICE`, `ATTRIBUTION.md` and all per-asset license files from the upstream bundle.
- [Noto Sans SC](https://github.com/google/fonts/tree/main/ofl/notosanssc) ships unchanged in the editor bundle for offline Chinese text. Its SIL Open Font License 1.1 is retained in `fonts/OFL.txt`.
- The Phase E selection fill adapts Atelier’s `fill.ts` to `apps/server/src/features/editors/photocraft-fill-image.ts` and `apps/web/src/lib/photocraft/fill-geometry.ts`. Atelier’s `PhotoCraftFillBar.tsx` informs `apps/web/src/components/editors/photocraft-fill-bar.tsx`, `apps/web/src/components/editors/photocraft-fill-progress.tsx`, and their styles in `apps/web/src/app/globals.css`. The Zora relay in `integrations/photocraft/bridge/photocraft-bridge.js` forwards Atelier’s fill protocol from the same pinned MIT revision.

Canvas workflow adaptations use [Atelier Canvas @ 7119127ddabfbdb87dcce78c0bacb833fa6b9521](https://github.com/zhengxinlan1995-code/Atelier-Canvas/tree/7119127ddabfbdb87dcce78c0bacb833fa6b9521), MIT License, Copyright (c) 2026 桥豆麻衣酱工作室 (Atelier Canvas Contributors). The full MIT text is preserved in the license above.

| Atelier Canvas source | Zora file under `apps/web/src/components/workflow/` |
| --- | --- |
| `src/utils/canvasAlignment.ts` | `utils/canvas-alignment.ts` |
| `src/app/canvasNodes/useCanvasArrangeCommands.ts` | `hooks/use-workflow-arrange.ts` |
| `src/components/UI/AlignPanel.tsx` | `nodes/multi-selection-compare-bar.tsx` (icon mapping) |
| `src/app/canvasAgent/canvasAgentViewportFlight.ts` | `utils/agent-viewport-flight.ts` |
| `src/app/canvasAgent/canvasAgentWriteLock.ts` | `utils/agent-write-lock.ts` |
| `src/features/videoFrames/videoFramesRuntime.ts` | `utils/video-frame-extract.ts` |
| `src/components/nodes/inputImage/markers/useInputImageMarkers.ts` | `hooks/use-image-markers.ts` |
| `src/components/nodes/MarkerLayer.tsx`, `src/components/nodes/MarkerPoint.tsx` | `nodes/image-marker-editor.tsx` |
| `src/utils/markerMask.ts`, `src/features/smartEdit/composite.ts` | `utils/image-markers.ts` |
| `src/components/UI/lightControl/types.ts`, `src/components/UI/lightControl/utils.ts`, `src/components/UI/lightControl/relightMapping.ts`, `src/components/UI/lightControl/lightGeometry.ts`, `src/components/UI/lightControl/useAnimatedLightPosition.ts` | `utils/relight-math.ts` |
| `src/components/UI/lightControl/relightPrompt.ts` | `utils/relight-prompt.ts` |
| `src/components/UI/lightControl/relightLiveGeometry.ts`, `src/components/UI/lightControl/relightLiveParams.ts`, `src/components/UI/lightControl/relightLiveRenderer.ts` | `utils/relight-live-renderer.ts` |
| `src/components/UI/lightControl/LightSphere.tsx` | `nodes/relight-sphere.tsx` |
| `src/components/UI/lightControl/RelightLivePreview.tsx` | `nodes/image-relight-dialog.tsx` |
| `src/utils/qwenMultiangleCamera.ts` | `utils/multi-angle-camera.ts` |
| `src/components/nodes/multiAngle/DraggableAnglePreview.tsx`, `src/components/nodes/multiAngle/AngleControlRow.tsx`, `src/components/nodes/multiAngle/AngleAdjustIcon.tsx` | `nodes/image-multi-angle-dialog.tsx` |
