# Code review of `app/` and `packages/webui-shared` (2026-12-31)

The review found no high-severity problem. It found 30 medium bugs, 53 low ones and 21 possible improvements (2 of them medium), 12 duplicates worth merging, and 16 hard-coded values or groups of values, 4 of which can be read at runtime.

The ones to fix first:

- **RUN-1:** a benchmark can start while llama-server is being launched, so two models share the cards.
- **CHT-1:** a chat message sent while llama-webui is unreachable is lost without an error.
- **CHT-5:** chat replies and quality runs can be recorded under a model that did not answer.
- **PRO-1:** a command pasted with `\` line endings gives a profile that should not start.
- **DL-5:** leaving the page during a deletion can hide a model and keep its files on the disk.
- **BEN-1:** Tuning can recommend an integrated GPU over the dedicated card.

## Scope and method

- **Code:** `master` at `238e1fb`: `app/server`, `app/src`, `app/build`, `app/bin` and `packages/webui-shared/src`, 471 files and about 65,000 lines. Left out: the generated `components/ui`, `testdata`, `site/` and `scripts/`. Tests were used as evidence, not reviewed.
- **How:** the code was split into ten lots, each read in full by a separate Claude agent, then one pass over the whole looked for duplicates and hard-coded values. The code behind every finding kept here was then read again outside its lot; the reproductions were run by the agent of the lot, by that second reading, or both.
- **Already known:** open issues and the `design choice` entries of `docs/superpowers/poc-effect/defects.md` are not reported.
- **Nothing was fixed.** This file is the only change.

Each finding has:

- **Evidence.** _Reproduced_: the repository's own function was run with the input described and gave the wrong result. _Read_: the defect follows from the code but was not run. _To confirm_: it depends on hardware or timing that was not available.
- **Severity.** _High_: data loss, a security problem or a feature that does not work for most users. _Medium_: a wrong result or a lost action in ordinary use. _Low_: rare, cosmetic or maintenance.
- **Effort.** _S_: a few lines and a test. _M_: several files or a schema change. _L_: needs a design first.

Paths are shortened: `S/` is `app/server/`, `W/` is `app/src/`, `P/` is `packages/webui-shared/src/`.

## Bugs, medium

### Launching llama-server

#### RUN-1. A benchmark can start while llama-server is being launched

_Read · effort M_ · `S/supervisor/Supervisor.ts:509-544`, `S/bench/gate.ts:96-112`, `S/supervisor/http.ts:62-88`, `S/profiles/removeProfile.ts:8-14`

`doStart` waits for the dry run (3 s, up to 10 s more for a stuck tool) while the state is still `idle`; it becomes `starting` only once the process is spawned. The benchmark gate looks at the state alone, so it takes the cards, then llama-server is spawned beside the benchmark: out of memory, or a run saved as `ok` with wrong figures. A switch is easier to hit than a start, because the gate waits for `stopping` to end and then sees the `idle` in between. The same window lets the profile being started be deleted.

**Fix:** publish that an operation is in progress (or a "preparing" state naming the profile) before the dry run, and have the gate and the profile deletion honour it.

#### RUN-2. `~` is not expanded in the data directory

_Read · effort S_ · `S/config/AppConfig.ts:41-46`, `S/db/Db.ts:31-34`

`LLAMA_WEBUI_DATA_DIR=~/llama-data` in `.env`, or `--data-dir=~/llama-data`, creates a folder named `~` in the current directory and opens an empty database there: profiles and history seem lost. Every other path a person writes goes through `expandHome`.

**Fix:** apply `expandHomeIn` to the option and the variable.

### Profiles and arguments

#### PRO-1. A command pasted with `\` line endings gets blank arguments

_Reproduced · effort S_ · `P/shell.ts:14-27`, `W/components/args/argsText.ts:17-20`

`-c 4096 \⏎  -ngl 99 \⏎  --jinja` gives `["-c","4096"," ","-ngl","99"," ","--jinja"]`; without indentation, the flag itself becomes `" -ngl"`. The profile is saved with no warning, and llama-server should refuse to start (`invalid argument`, read in llama.cpp, not run). This is how most model cards print their commands.

**Fix:** remove `\` followed by a line break before splitting, in both places.

#### PRO-2. The profile form stays "unsaved" after a save, and can write old values over new ones

_Reproduced for the text comparison, read for the rest · effort S_ · `W/features/profiles/ProfileForm.tsx:42,49,60-93`, `W/features/profiles/ProfilesPage.tsx:163`

The form compares what was typed with the saved profile and never takes the saved version back. Typing `-c 32768 -ngl 99` on one line and saving leaves Save enabled and "Start this profile" disabled with "Save first"; saving again changes nothing. A profile edited in another tab has the opposite problem: this form keeps the old values and Save writes them back.

**Fix:** set the draft from the saved profile after a save; when `updatedAt` changes, refresh an untouched form and warn on an edited one.

#### PRO-3. The flag catalogue never updates after the binary changes

_Read · effort S_ · `W/lib/flags.ts:22-33`

The page keeps the first catalogue, or the first error, until it is reloaded. After fixing a wrong binary, "Flag help unavailable" remains; after switching to a newer build, its new flags are marked "Unknown to this llama-server".

**Fix:** key the store on the `binary` setting and do not keep an error.

### Monitoring and memory map

#### MON-1. Cached tokens show 0 when a prompt lasts longer than one tick

_Reproduced · effort S_ · `P/llama/metrics.ts:115-139`, `S/monitor/tick.ts:248`

llama.cpp counts the cached tokens when a prompt starts and the prompt tokens when it ends. A tick in between sees only the cached ones, is dropped as "no request", and the count is lost. 20,000 cached tokens show as 0; read in one tick, they show as 20,000.

**Fix:** carry a delta that holds only cached tokens over to the next one.

#### MON-2. The model disk is never looked up again when a profile changes model

_Read · effort S_ · `S/monitor/Monitor.ts:219-230`

The disk is remembered per profile id. After a profile moves to a model on another drive, the Dashboard, System and Topology pages keep showing the old drive's activity until llama-webui restarts.

**Fix:** key the entry by the model path.

#### MON-3. With `-sm tensor`, most ways of writing `-ts` are ignored

_Reproduced · effort M_ · `S/monitor/placementLog.ts:57,378-392`, `S/memory/serverArgs.ts:8-21`

The split is read from the logged command line with a regular expression. A repeated `-ts` takes the first value instead of the last, `--tensor_split` and `LLAMA_ARG_TENSOR_SPLIT` are not seen, and a quoted `'3, 1'` gives no card anything. With 3 to 1, the second card shows three times its real weights on Topology and in the memory map.

**Fix:** read the launched arguments and variables with `paramsFromServerArgs` instead of the log line.

#### MON-4. The memory map shares the KV cache at the wrong context when llama.cpp chose it

_Reproduced on a synthetic model · effort M_ · `S/memory/layout.ts:358-373`, `S/tuning/memory.ts:80-100`

Without `-c`, llama.cpp's fit can lower the context, but the map still shares the cache with the context in the file. On a sliding-window model fitted to 16,384 tokens, the full layer shows 510 MiB instead of 249; the total per card is right. `--swa-full` is ignored in the same place.

**Fix:** use the context the loaded server reports, and full-size sliding layers with `--swa-full`.

#### MON-5. A GPU link can read far above 100% of its capacity

_To confirm on a card · effort S_ · `W/features/topology/flows.ts:205,225`, `S/collectors/nvml/read.ts:52,286-290`

The throughput is kept for 5 s while the link generation is read every time. When a transfer ends and the card drops to Gen1, the old throughput is divided by the new, smaller capacity, which turns the link red.

**Fix:** keep the generation and width with the throughput they were read with.

#### MON-6. Two identical GPUs cannot be told apart in the Topology details

_Read · effort S_ · `W/features/topology/flows.ts:368,481,504,507`, `W/features/topology/Detail.tsx:90`, `W/features/topology/Hud.tsx:175-180`

Spill notices and peer-to-peer lines use the card's full name. With two RTX 5090s, both lines read the same, and the details use that text as a React key, which then repeats. `shortNames` already solves this elsewhere in the same file.

**Fix:** use `shortNames` everywhere, and a unique key.

### Models and downloads

#### DL-1. The disk space check counts bytes already downloaded

_Read · effort S_ · `S/downloads/Downloads.ts:258-269`, `S/downloads/DownloadsRepo.ts:164`

Only finished files count as done. With 55 of 60 GiB written and 20 GiB free, a further 10 GiB model is refused with "Not enough disk space" although 16 GiB are needed.

**Fix:** deduct the `.part` files of the active items.

#### DL-2. A download can resume the partial file of another version

_Read · effort M_ · `S/downloads/Downloads.ts:610`, `S/downloads/transfer.ts:348-357`

Stale partial files are dropped for an update only. If the author replaces a file after a failed download, the next one completes the old part, then fails on the checksum and starts again from zero. Where the Hub gives no sha256, the mixed file is accepted.

**Fix:** remember the sha256 or commit of a `.part`, and resume only the same version.

#### DL-3. A truncated GGUF is listed as a healthy model

_Reproduced · effort M_ · `S/models/gguf.ts:281-284`, `S/models/sizes.ts:21-29`, `S/models/GgufReader.ts:100-110`

A file cut short by an interrupted copy is parsed without a warning, with negative tensor sizes that lower the memory estimate. The failure only appears when llama-server loads it.

**Fix:** refuse a file whose last tensor lies past its end, or that has unnamed tensors.

#### DL-4. Models with a different head count per layer are read as having one head

_Reproduced · effort S_ · `S/models/gguf.ts:368-373`

`attention.head_count` can be a list (Laguna, Step3.5, OpenELM, Nemotron-51B). `[48,64,64,64]` is read as 1: the dialogs show one head, and the estimate of the KV cache and compute buffers can be far too small.

**Fix:** read the list as `head_count_kv` already is, and clear `model_cache` in a migration.

#### DL-5. Leaving the page during a deletion can lose a model and keep its files

_Read · effort S_ · `S/models/usage.ts:174-193,227-240`, `S/models/http.ts:81-84`

A client that disconnects interrupts the request. Files already renamed to `.<name>.llama-webui-deleting` are then neither put back nor deleted: the model disappears from the list while tens of GiB can stay hidden on disk.

**Fix:** make the deletion uninterruptible, and clean up leftovers at startup.

### Benchmarks and tuning

#### BEN-1. An integrated GPU can be chosen over the dedicated card

_Reproduced · effort M_ · `P/tuning.ts:331-341`, `S/tuning/estimate.ts`

Only the names of desktop Ryzen iGPUs are recognised. `Intel(R) UHD Graphics 770` and `AMD Radeon 780M Graphics` count as dedicated cards. With a build that has the Vulkan backend, beside a 12 GiB RTX, the recommendation put the whole 19.5 GiB model on the Intel iGPU. Its memory is system RAM, which is not checked.

**Fix:** recognise these names, or set integrated GPUs aside whenever a dedicated card is present.

#### BEN-2. The RAM of the running server is not given back to the estimate

_Reproduced for the effect of less RAM, read for the cause · effort M_ · `S/tuning/TuningHardware.ts:46-57`, `S/tuning/match.ts`

The VRAM held by the managed llama-server is counted as free, since a restart would free it; its locked RAM is not. Launch the recommended `--moe-cache-fit` configuration, open Tuning again, and it proposes something slower or says the model does not fit.

**Fix:** add the unreclaimable memory of the managed process back to the available RAM.

#### BEN-3. The model disk check misses network drives

_Reproduced · effort S_ · `S/tuning/sysinfo.ts:92-108,399`

An automounted NFS share is reported as `autofs`, a mount point with a space as the root's file system, and a models folder that is a symlink is not followed. All three pass as a local disk.

**Fix:** resolve the path, decode the escapes of `/proc/mounts`, and keep the last of two equal mount points.

#### BEN-4. The automatic name of a sweep can be too long, and the plan is refused

_Reproduced · effort S_ · `W/lib/tuning.ts:121-125,266-268`, `P/sweep.ts:67-73`

The name is built from the model's file name, the preset and the date, with a limit of 80 characters. `Llama-4-Maverick-17B-128E-Instruct-UD-Q4_K_XL-00001-of-00005` gives 90 to 97, so the plan shows only "80 characters at most" and no Launch button.

**Fix:** drop the shard number with `stem` and shorten the model part to fit.

#### BEN-5. The sweep plan can be computed for another context than the one launched

_Reproduced · effort S_ · `W/lib/tuning.ts:278,337-340,454-474`, `S/tuning/space.ts:43`

Changing the preset asks for the plan before the new estimate arrives, and pinning a flag does not ask for a new plan at all. The verdicts are then for 32,768 tokens while the sweep starts at 65,536.

**Fix:** ask for the plan again when an estimate changes the context.

### Chat

#### CHT-1. A message sent while llama-webui is unreachable disappears

_Reproduced · effort S_ · `W/lib/chat.ts:113-127,151`, `W/features/chat/Composer.tsx:18-22`, `W/features/chat/ChatPage.tsx:67-74`

The text box is cleared before the message is accepted. If the request fails, no error is shown and the text is gone. A refusal (409) shows an error but loses the text too. Issue #134 plans a "server unreachable" screen; the lost text is a separate matter.

**Fix:** clear the box once the reply has started, and show the error otherwise.

#### CHT-2. Two quick switches can show the wrong conversation

_Reproduced · effort S_ · `W/lib/chat.ts:145-166`

Open a long conversation, then a short one: the late answer of the first replaces the second. The address says `/chat/2`, the page shows 1, and the next message goes to 1.

**Fix:** number the requests and ignore an answer that is not the latest.

#### CHT-3. After a restart during a reply, the next message starts a new conversation

_Reproduced for the empty page, read for the new conversation · effort S_ · `W/lib/chat.ts:113-126,162-165`, `W/features/chat/ChatPage.tsx:67-74`

The page tries to reread the conversation while the server is down, fails, and never tries again. It stays empty at `/chat/5`, and sending creates another conversation.

**Fix:** reopen the conversation of the address when `/ws` reconnects.

#### CHT-4. Code in a streaming reply can stop updating

_Read · effort S_ · `W/features/chat/CodeBlock.tsx:12-28,48-54`

A pause of more than 120 ms highlights the block; when the reply goes on, the old highlighted version stays on screen until the next pause.

**Fix:** keep the code with its highlighted version, and show plain text when they differ.

#### CHT-5. Replies and quality runs can be recorded under a model that did not answer

_Reproduced · effort M_ · `S/chat/target.ts:41-46`, `S/quality/serverSnapshot.ts:49`, `S/chat/ChatRuns.ts:369-377`

The model is read from the profile as it is now, not from the server that is running. Change the model of the running profile, and later replies and quality runs carry the new model's name while the old one answers. Comparisons between runs are then wrong.

**Fix:** keep the model path with the launched command, and prefer the one `/props` reports.

### Quality benchmarks

#### QUA-1. With a seed, every sample of a question is the same request

_Reproduced · effort S_ · `S/quality/plan.ts:59-69`, `S/quality/QualityRunner.ts:452-456`

Asking for four samples with a seed sends the same body four times, so the extra samples cost time and measure nothing.

**Fix:** send `seed + sample`.

#### QUA-2. A run stopped while preparing, then resumed, shows too short a duration

_Reproduced · effort S_ · `P/quality.ts:340-353`, `S/quality/QualityRunner.ts:335,741-745`

The time it spent stopped is subtracted although the run had not started: after an hour's pause, the duration shows 0.

**Fix:** count no pause while `startedAt` is empty.

### Other pages

#### PAG-1. Logs stop following once the view holds 10,000 lines

_Reproduced for the cause, read for the effect · effort S_ · `W/features/logs/LogsPage.tsx:57-67`, `W/lib/logs.ts:6`

Auto-follow reacts to the number of lines, which stops changing when the view is full. The newest lines can then go below the screen while the switch is still on. The build output has the same list and does it right.

**Fix:** follow the number of the last line, as `RunCard.tsx:150-153` does.

#### PAG-2. System › Checks: "No model" cannot be selected

_Read · effort S_ · `W/features/system/ChecksCard.tsx:55,63-75,130`

"No model" is stored as `null`, which also means "nothing chosen yet", so the page puts the first model back.

**Fix:** use `undefined` for "not chosen yet".

## Improvements, medium

#### PRO-4. Unsaved profile edits are dropped silently

_Read · effort S_ · `W/features/profiles/ProfilesPage.tsx:57,83,94,140,163`, `W/features/profiles/ProfileForm.tsx:242-257`

Selecting another profile, "New profile", Import, Duplicate or leaving the page discards the edits. Duplicate also copies the saved version, not the one on screen.

**Fix:** ask before leaving an edited form, and disable Duplicate while it is edited.

#### BEN-6. `-t` counts efficiency cores on hybrid Intel CPUs

_Read, slowdown not measured · effort S_ · `S/tuning/estimate.ts:138`, `S/hardware/cpu.ts:25-27`

On an 8P+8E CPU the recommendation writes `-t 16`, where llama.cpp alone skips the efficiency cores and uses 8.

**Fix:** count the physical cores listed in `/sys/devices/cpu_core/cpus` when it exists.

## Bugs, low

### Server, launch and development

- **RUN-3. A server on several addresses, a UNIX socket or with `--api-prefix` stays "starting" forever.** `P/llama/health.ts:10-14`, `S/supervisor/Supervisor.ts:327-348`, `P/profile.ts:16-30`. The health address is not valid for these. Probe the first address and add the prefix, or refuse the values when saving. _Reproduced for the address · M_
- **RUN-4. An external server restarted within 2 s keeps its old PID.** `S/supervisor/Supervisor.ts:641-649`. Per-process figures and the chat's server properties stay those of the old one. Look the PID up again when the old one is dead and the port still answers. _Read · S_
- **RUN-5. A Vite configuration restart runs two dev servers on one database.** `app/build/devServer.ts:155-221`. Vite starts the new server before closing the old one. Keep the child process outside the plugin instance and wait for its end. _Read · S_
- **RUN-6. An empty `LLAMA_WEBUI_HOST=` exposes `pnpm dev` to the network.** `app/vite.config.ts:34-35`. Production treats an empty variable as unset; dev listens on every interface, and an empty port gives a random one. Use `||`. _Read · S_

### Profiles, settings and setup

- **PRO-5. `-ts 3/1` and `-ts .5,.5` are not read from a profile**, although llama.cpp accepts them. `P/bench.ts:428-432,504-506`. A benchmark started from such a profile refuses the flag. _Reproduced · S_
- **PRO-6. A profile page offers Start and Delete while the server is stopping.** `W/features/profiles/ProfileForm.tsx:48,230,284`. The server refuses both. _Read · S_
- **PRO-7. After the last launched profile is deleted, the Server page shows its number and Start is off.** `W/features/server/ServerPage.tsx:64-66,98,115`. Suggest a profile that exists. _Read · S_
- **SET-1. Two quick switches on Monitoring undo each other.** `W/features/settings/SettingsPage.tsx:236,242,248`, `W/features/settings/fields.tsx:126`. Each sends the whole object. Send only the field that changed. _Read · S_
- **SET-2. A field keeps its error after the saved value is typed back.** `W/features/settings/fields.tsx:33-35,62-64`, and the same in `W/features/chat/SamplingPanel.tsx:112-124`. Clear the error when the value is valid and unchanged. _Read · S_
- **SET-3. Setup checklist: a late report replaces a newer one.** `W/features/home/setup/SetupChecklist.tsx:35-47,56-58`. Ignore an answer that is not the latest. _Read · S_

### Monitoring, memory map and topology

- **MON-7. History carries over between two external servers whose PID is unknown.** `S/monitor/tick.ts:117-120`. The new server shows the requests of the old one. Reset when the server becomes inactive. _Reproduced · S_
- **MON-8. An AMD card used by another user's llama-server reads as 0 bytes instead of unknown.** `S/collectors/amdgpu.ts:69-71`, `S/monitor/gpus.ts:61-62`. The card then leaves the Dashboard. Tell an unreadable `/proc/<pid>/fd` from an empty one. _Read · S_
- **MON-9. With an offline CPU, core numbers shift.** `S/collectors/system.ts:34,95-109,127-137`. Core 2 is shown as 1, and the mean frequency reads the wrong cores. Keep the kernel's number with each core. _Reproduced for the shift · S_
- **MON-10. NVMe drives under native multipath would be counted twice.** `S/collectors/disk.ts:28-37`, `S/hardware/pci.ts:136-155`. Skip entries marked `hidden`. _To confirm on such a machine · S_
- **MON-11. The `nvidia-smi` fallback drops a card whose memory is `[N/A]`**, while NVML keeps it. `S/collectors/nvidia.ts:46`. Read an unknown size as 0. _Read · S_
- **MON-12. The dry run keeps `--log_file` and `--log_disable` written with underscores.** `P/llama/dryRun.ts:57`. The tool then writes to the server's log file. Normalise the name before the check. _Reproduced · S_
- **MON-13. The GPU card shows 0% when utilization is not reported**, where the documentation promises `—`. `W/features/system/GpuCard.tsx:46`. _Read · S_
- **MON-14. "Busy slots" rounds an average to a whole number.** `W/features/dashboard/ContextCard.tsx:78,89`. An average of 1.5 shows 2. _Read · S_
- **MON-15. The Dashboard says "llama-server is stopped" before the first data arrives.** `W/features/dashboard/DashboardPage.tsx:24,38-49`. Show a placeholder instead. _Read · S_
- **MON-16. The memory map says "Nothing is generated now" while a slow model generates.** `W/features/memory/FlowBar.tsx:20-25`, `P/llama/metrics.ts:65-80`. A tick with no new token counts as idle. _Reproduced · S_
- **MON-17. The Topology drawing can follow the mouse with no button held.** `W/features/topology/useStageCamera.ts:94-126`. A press released outside the frame before the drag starts is never ended. Check `event.buttons`. _Read · S_
- **MON-18. A sideways swipe on the Topology drawing recentres it and closes the details.** `W/features/topology/useStageCamera.ts:67-84`. Ignore a wheel event with no vertical movement. _Read · S_
- **MON-19. CPU thread tiles disappear from 384 threads.** `W/features/topology/BoardView.tsx:165-171`. Their computed height reaches 0. _Read · S_

### Models and downloads

- **DL-6. A `.GGUF` file can be downloaded but never appears as a model.** `S/hf/variants.ts:9,19`, `S/models/scan.ts:103`, `P/api/ModelsApi.ts:94`. One side ignores case, the others do not. _Read · S_
- **DL-7. `HF_HOME=~/…` in `.env` is not expanded**, so the token is not found. `S/hf/token.ts:41-50`. _Reproduced · S_
- **DL-8. A models scan asked for during another one is dropped.** `W/lib/models.ts:40-55`, `W/lib/downloads.ts:264-267`. A model just downloaded can be missing. Scan once more at the end. _Reproduced · S_
- **DL-9. The model picker says "No files" for a search without a match, and "Loading…" forever after a failed scan.** `W/features/models/ModelPicker.tsx:60`. _Read · S_
- **DL-10. An old error hides good data** in the model dialog and the repository view. `W/features/models/ModelDetailDialog.tsx:49-65`, `W/features/models/hf/RepoView.tsx:96-116`. Clear it on success, and show it beside the data. _Read · S_

### Benchmarks, tuning and quality

- **BEN-7. A llama-bench flag with a range or repeated is accepted, but only one result is kept.** `P/bench.ts:209`, `P/llama/bench.ts:33`. `--poll 0 --poll 50` runs both and drops one. Refuse these forms. _Reproduced for the acceptance · S_
- **BEN-8. A profile made from a server run loses the folder its relative flags need.** `S/bench/toProfile.ts:41-75`. `--chat-template-file my.jinja` is then looked for in the models folder. _Reproduced · S_
- **BEN-9. Cancelling a sweep just before an item begins still runs that item.** `S/bench/BenchRunner.ts:579-611,749-771`, `S/bench/BenchRunsRepo.ts:290-303`. Check the cancellation when the item is registered, and start only a `queued` row. _Read · S_
- **BEN-10. Stopping the app while llama-server restarts marks a finished sweep "interrupted".** `S/bench/BenchRunner.ts:627-631,797-801`. Resume then answers "Nothing to resume". _Read · S_
- **BEN-11. A sweep whose prompt fills its context fails every validation with only `responded 400`.** `S/bench/BenchRunner.ts:715`, `P/sweep.ts:210`, `S/bench/trial.ts:169`. Size the context to the prompt and pass on llama-server's reason. _Read · S_
- **BEN-12. The IOMMU check knows only three kernel options.** `S/tuning/checks.ts:408-419`. It asks for `iommu=pt` on a machine already in passthrough by default. Read `iommu_group/type` of each card. _Read · S_
- **BEN-13. Tuning can show the estimate of the previous model.** `W/lib/tuning.ts:289-314,387-397`. Its answer is discarded only 300 ms after the change. _Reproduced · S_
- **BEN-14. Choosing the profile "None" in Tuning keeps the old estimate and plan.** `W/lib/tuning.ts:412-425`. Refresh them, as removing the draft model does. _Reproduced · S_
- **BEN-15. Late answers replace newer state on the Benchmark and Tuning pages.** `W/lib/bench.ts:281-324`, `W/lib/tuning.ts:426-441,522-544`. A run that ended can stay shown as running, with Run disabled. Share the guard `W/lib/downloads.ts` already has. _Reproduced · M_
- **BEN-16. Suggested `-ncmoe` values can exceed the number of layers.** `W/lib/tuning.ts:167`, `W/features/tuning/SpaceEditor.tsx:42`. On a 48-layer model, 48 and 52 load and measure the same configuration twice. _Reproduced for the values · S_
- **BEN-17. The elapsed time of a resumed or validated sweep includes the time it was stopped.** `W/features/tuning/SweepCard.tsx:106`. _Read · M_
- **BEN-18. The p, n and r fields of a sweep cannot be emptied while typing.** `W/features/tuning/SpaceEditor.tsx:393-400`. _Read · S_
- **BEN-19. `/bench?run=<id>` handles a missing run, a full selection and active filters badly.** `W/features/bench/BenchHistory.tsx:64-81`. The filter can no longer be changed, or a fifth run is selected. _Read · S_
- **BEN-20. The run comparison hides some differences.** `W/features/bench/BenchCompareDialog.tsx:12-25,118-150`. llama-bench flags, variables, draft model and projector have no row, and two identical cards give two rows with the same name. _Read · S_
- **BEN-21. Tuning accepts pinned values the server refuses**, such as `-t 2000`, and refuses the valid `-ngl auto`. `W/features/tuning/actions.ts:106-134`, against `P/bench.ts:48-60`. Use the shared schemas. _Reproduced · S_
- **QUA-3. Two questions are enough for a "significant" difference.** `P/qualityStats.ts:52-94`. When all differences are equal the interval has no width: two questions give `[1, 1]`. Require a minimum number of questions and use bounds that hold for this case. _Reproduced · S_
- **QUA-4. The quality history can stay empty** after the last run of the chosen benchmark is deleted. `W/features/quality/QualityHistory.tsx:51-58,71`. _Read · S_
- **QUA-5. The time estimate is not refreshed when a run ends.** `W/features/quality/QualityForm.tsx:340-354`. _Read · S_

### Chat

- **CHT-6. Ids of deleted conversations are given again.** `S/db/migrations.ts:152-175`. A tab left open on the old one then writes into the new one. Rebuild the tables with `AUTOINCREMENT`. _Reproduced · M_
- **CHT-7. A conversation read while its reply ends can keep a partial text.** `S/chat/http.ts:31-37`. Read "is live" before the messages. _To confirm, short window · S_
- **CHT-8. Opening another conversation after scrolling up does not go to the bottom.** `W/features/chat/Thread.tsx:15-22`. Swap the two effects. _Read · S_
- **CHT-9. The "reply in progress" dot goes stale in the list.** `W/lib/chat.ts:79-109,137-143`. _Read · S_
- **CHT-10. Footnote links open a new tab.** `W/features/chat/mdComponents.tsx:15-19`. Keep `#…` links in the page, with their `id`. _Read · S_

### Everywhere

- **GEN-1. A refused copy fails silently** in nine places, for example `W/features/chat/CodeBlock.tsx:39`, `W/features/bench/BenchHistory.tsx:303` and `W/features/tuning/RankingTable.tsx:198`. Four others do show an error. Use one copy action that does. _Read · S_
- **GEN-2. Two API descriptions are wrong.** `P/api/DownloadsApi.ts:95` names a `failed` status that is `error`; `P/api/BenchApi.ts:28` leaves out the draft model. _Read · S_

## Improvements, low

- **RUN-7.** Closing the terminal (SIGHUP) skips the shutdown steps in production, though dev handles it: `S/runtime/runApp.ts:43-44`. _S_
- **PRO-8.** `hf.co/org/repo:QUANT`, the form Ollama commands use, is treated as a text search: `P/hf.ts:36`. _S_
- **SET-4.** A failed first read leaves the llama.cpp tab on a placeholder with no reason, and the setup checklist with no way to skip: `W/features/settings/LlamaCppTab.tsx:36`, `W/features/home/setup/SetupChecklist.tsx:52-94`. _S_
- **MON-20.** The model disk is unknown on btrfs, and not linked to its drive under LUKS or LVM: `S/collectors/disk.ts:50-66`. _M_
- **MON-21.** A Vulkan llama-server on an NVIDIA card is probably not seen as using it, because only compute processes are listed: `S/collectors/nvml/read.ts:221-242`. To confirm on a Vulkan build. _M_
- **MON-22.** AMD integrated GPUs show only their reserved memory, not the system memory they use: `S/collectors/amdgpu.ts:46,212-213`. _M_
- **MON-23.** With two processors, only the first one's temperature is shown: `S/collectors/system.ts:83-93`. _S_
- **MON-24.** The memory map's search does not know the card's name: `W/features/memory/layout.ts:258-262`. _S_
- **MON-25.** The same GPU has different colours on the Dashboard and on Topology: `W/features/topology/flows.ts:882-890`, `W/features/dashboard/SystemCard.tsx:11,75`. _S_
- **MON-26.** Each update carries 40 recent requests and the page shows 20: `P/llama/metrics.ts:139`, `W/features/dashboard/RequestsTable.tsx:7`. _S_
- **DL-11.** Any git failure is reported as a missing llama.cpp tag: `S/llamaBuild/LlamaRepo.ts:161-175,290-295`. _S_
- **DL-12.** A download that gets a 429 ignores the wait the Hub asks for: `S/downloads/transfer.ts:248-252,396-419`. _S_
- **DL-13.** The download sheet does not say that a file is larger than the free space before the click: `W/features/models/hf/RepoView.tsx`. _M_
- **BEN-22.** The plan of a sweep has no limit on its combinations and blocks the server while it is computed: 9,216 took 1.8 s. `P/sweep.ts:163`, `S/tuning/space.ts`. _S_
- **BEN-23.** The build age is unknown for the builds llama-webui compiles, though `build.json` holds it: `S/tuning/sysinfo.ts:46-58,356-358`. _S_
- **QUA-6.** The time estimate ignores the concurrency typed in Advanced: `W/features/quality/QualityForm.tsx:129,344`. _S_
- **CHT-11.** A reply cut by the token limit looks finished, because `finish_reason` is not read: `S/chat/ChatRuns.ts:298-312`. _M_
- **GEN-3.** The page does not notice a `/ws` connection that died without closing: `W/lib/ws.ts:63-91`. Reconnect after 45 s without a message; the server pings every 15 s. _S_
- **GEN-4.** Unused state: `lastMessage` (`W/lib/ws.ts:9,80`), which wakes every subscriber on each message, and the empty `MILESTONE_BY_PATH` (`W/app/routes.ts:73`) with its placeholder page. _S_

## Duplicated code

### Copies that already differ, or whose drift would cause a bug

- **DUP-1. Requests for Hub files,** three times: `S/downloads/transfer.ts:49,218-242`, `S/hf/remoteGguf.ts:11,27-33,94-113`, `S/quality/QualityDatasets.ts:40,443-468`. All hold the redirect limit and the rule that the token goes to the Hub only. `HfClient.follow` differs on purpose.
- **DUP-2. The list that follows its end:** `W/features/logs/LogsPage.tsx:27,43-67,141-184` and `W/features/settings/RunCard.tsx:124-196`. The difference is bug PAG-1.
- **DUP-3. A model name from a path:** `W/lib/stem.ts:2`, `W/lib/tuning.ts:121-125`, `W/features/bench/format.ts:5`. Only `stem` drops the shard number; this feeds BEN-4. File names are also cut by hand in `W/features/models/hf/details.ts:15` and `W/features/profiles/ProfilesPage.tsx:20`.
- **DUP-4. What a tensor is for, from its name:** `S/memory/kinds.ts:7-36` and `W/features/memory/kinds.ts:65-75`, already different.
- **DUP-5. llama.cpp's launch log lines:** `S/monitor/placementLog.ts:24-25,51-52` and `P/llama/fitLog.ts:26-30`. If llama.cpp rewords one, Topology and the memory map disagree.
- **DUP-6. "Is this a flag":** two different rules over six places: `P/args.ts:4`, `P/llama/dryRun.ts:45`, `P/bench.ts:463`, `P/llama/flags.ts:175`, `W/components/args/argsText.ts:4`, `W/components/args/highlight.tsx:4`. `argsText.ts:47` also repeats `ENV_NAME` of `P/settings.ts:4`.
- **DUP-7. The labels of the benchmark flags:** `W/features/bench/BenchCompareDialog.tsx:12-25` and `W/features/tuning/actions.ts:138-161`, beside `P/bench.ts:116-133`.
- **DUP-8. SIGTERM, then SIGKILL:** `S/supervisor/Supervisor.ts:579-590` and `S/bench/trial.ts:68-84`; and the `setpriv --pdeathsig KILL` prefix in `S/supervisor/command.ts:194` and `S/bench/execute.ts:140`.
- **DUP-9. The `/ws` reconnection rule,** in ten stores of `W/lib/`, with four copies of the `WsLike` type.
- **DUP-10. PCI vendors, GPU listing and `MemTotal`:** `S/hardware/pci.ts:74-78,160,234` and `S/monitor/placementMemory.ts:21-25,42`, `S/collectors/system.ts:44`.
- **DUP-11. "Is a check due" (6 h, or 5 min after a failure):** `S/models/ModelUpdates.ts:47-48,308-309` and `S/llamaBuild/LlamaRepo.ts:37-38,252-253`.
- **DUP-12. Reading a program's `--help`:** `S/flags/Flags.ts:50-60`, `S/memory/DryRuns.ts:140-150`, `S/compat/Compat.ts:226-241`, with limits of 16 MiB and 1 MiB for the same kind of output.

### Small copies, harmless today

- **Server:** the "interrupted" message and error (`S/bench/BenchRunner.ts:66`, `S/bench/BenchRunsRepo.ts:411`, `S/quality/QualityRunner.ts:80`, `S/quality/QualityRunsRepo.ts:17`); the message of an unreachable llama-server (`S/llama/chatStream.ts:83-92`, `S/llama/modelsSse.ts:39-47`); `isFinal` (`S/downloads/DownloadsRepo.ts:76`), the opposite of `isDownloadActive`; the test of a CMake value that is "on" (`S/llamaBuild/cmake.ts:255`, `W/features/settings/buildOptions.ts:39`).
- **Shared:** `clamp01` three times (`P/llama/models.ts:99`, `P/qualityStats.ts:13`, `P/server.ts:165`); `NvidiaSource` rewritten in `P/setup.ts:41`; the values of `QualitySamples` in `P/api/QualityApi.ts:43,59` and `W/features/quality/QualityForm.tsx:31`.
- **Web:** `toast.error(errorMessage(e))` as `fail` in five stores; the copy button of `CodeBlock.tsx` and `Message.tsx`; the command block of `home/setup/Step.tsx` and `system/ChecksCard.tsx`; the pointer light of `GlassCard.tsx` and `StatTile.tsx`; the status badges of `BenchHistory.tsx` and `RankingTable.tsx`; `useReducedMotion.ts` beside `useMediaQuery.ts`; the two-choice switch of `TopologyPage.tsx` and `MemoryPage.tsx`; the list and names of the VRAM layers inside `W/features/topology/`.

## Hard-coded values

### Can be read at runtime

- **HAR-1. Sweep duration:** assumes a disk at 1.5 GiB/s even when Tuning has measured it. `P/sweep.ts:266-270`, called at `S/tuning/space.ts:81`; the measure is in `TuningMemo.diskSpeeds`. For 100 GiB at 500 MiB/s, it plans 67 s per load instead of 205 s.
- **HAR-2. Feed-forward width:** falls back to 4 × the embedding, although the GGUF header gives `feed_forward_length`. `S/models/gguf.ts:304-325`.
- **HAR-3. Working directory hint of a profile:** always `~/models`, not the configured models folder. `W/features/profiles/ProfileForm.tsx:162`.
- **HAR-4. Link to a gated dataset:** always huggingface.co, even with another `HF_ENDPOINT`. `W/features/quality/QualityForm.tsx:200`. If the terms exist only on the official site, a comment is enough.

### Written in several places, to define once

- **HAR-5. Default address and port:** `S/config/AppConfig.ts:39-40`, `app/vite.config.ts:34-35`, `S/config/Cli.ts:24,31`, `app/build/siteOpenApi.ts:18`; llama-server's 8080 in `W/features/profiles/ProfileForm.tsx:187`.
- **HAR-6. Limits of the settings and forms:** `W/features/settings/SettingsPage.tsx:27,201,277-278`, `W/features/quality/form.ts:47-49`, `W/features/tuning/SweepCard.tsx:19`, `W/features/tuning/SpaceEditor.tsx:158`, `W/features/settings/TargetPicker.tsx:23`, all restating a shared schema.
- **HAR-7. Memory thresholds:** 95% in `W/features/tuning/MemoryBars.tsx:10,100` and `S/tuning/placement.ts:319`; 85% in `W/features/models/hf/FitBadge.tsx:6,10` and `P/hf.ts:341`.
- **HAR-8. 10,000 log lines:** `S/logs/LogRing.ts:86`, `W/lib/logs.ts:6`, `P/logs.ts`, `P/api/LogsApi.ts`.
- **HAR-9. Default benchmark size (512, 128, 3):** `P/bench.ts`, `W/lib/bench.ts:84-86`, `W/lib/tuning.ts:363`.
- **HAR-10. Dataset names:** `S/quality/QualityDatasets.ts:34,36` and `P/quality.ts:100,109`.
- **HAR-11. "Every 6 hours" and "last three builds":** `W/features/settings/SettingsPage.tsx:210`, `W/features/settings/LlamaCppTab.tsx:44`, `W/features/settings/BuildsCard.tsx:21`, against `S/llamaBuild/LlamaRepo.ts:37` and `S/llamaBuild/builds.ts:22`.
- **HAR-12. The `validation ·` label:** written in `S/bench/BenchRunner.ts:717`, removed by a regular expression in `W/features/tuning/RankingTable.tsx:159` and `W/features/tuning/SweepHistory.tsx:67`.
- **HAR-13. API descriptions:** the reserved flags, the default settings, "5000 lines" and "2000 at most" are typed in the texts of `P/profile.ts`, `P/settings.ts`, `P/llamaBuild.ts` and `P/api/`. Build the texts from the constants.
- **HAR-14. `MiB` redefined:** `S/models/ModelUpdates.ts:52`, `S/bench/execute.ts:61`, `S/bench/vram.ts:19`, `W/features/tuning/HardwareCard.tsx:12`, and written out in about ten other files, beside `P/format.ts:9-10`.
- **HAR-15. The flags llama-bench must know:** `S/compat/Compat.ts:55` is not compared with `S/bench/execute.ts:125-134` by a test, unlike the two llama-server lists.
- **HAR-16. Topology figures:** "8 MiB/s" in the legend (`W/features/topology/Hud.tsx:223`) beside `REST_FLOOR_BPS`, and the widest link taken as Gen5 x16 (`W/features/topology/stageLook.ts:9-20`) although `P/topology.ts:164-171` knows Gen6.

### Checked, and right as they are

- The per-architecture tables of `S/models/gguf.ts`: none restates a value the header gives, and `scripts/ci/llama-tables.ts` compares them with llama.cpp every week.
- `CLK_TCK = 100` and the 512-byte sectors of `/proc/diskstats`: fixed by the Linux kernel on the supported processors.
- Port 8080 in `P/llama/process.ts:18`: llama-server's own default.

## Proposed pull requests

In this order; each is small enough to review alone and updates its documentation pages.

1. **Launch safety:** RUN-1, RUN-2.
2. **Pasted commands and the profile form:** PRO-1, PRO-2, PRO-3, PRO-4.
3. **Chat, messages and conversations:** CHT-1, CHT-2, CHT-3, CHT-4, CHT-8.
4. **The model that really answered, and seeds:** CHT-5, QUA-1, QUA-2.
5. **Downloads and deletion:** DL-1, DL-2, DL-5, with DUP-1.
6. **Reading GGUF files:** DL-3, DL-4, HAR-2 (one migration clears the cache).
7. **Tuning recommendation:** BEN-1, BEN-2, BEN-3, BEN-6, BEN-12.
8. **Sweeps:** BEN-4, BEN-5, BEN-9 to BEN-11, BEN-13 to BEN-16, HAR-1.
9. **Monitoring figures:** MON-1, MON-2, MON-5, MON-7 to MON-9, MON-11.
10. **Memory map and Topology:** MON-3, MON-4, MON-6, MON-12, MON-16 to MON-19, DUP-4, DUP-5.
11. **Logs, Checks and settings:** PAG-1 with DUP-2, PAG-2, SET-1 to SET-3, GEN-1.
12. **The other low findings,** by page.
13. **Constants and remaining duplicates:** HAR-5 to HAR-16, DUP-3 and DUP-6 to DUP-12.

For duplicates, the recommendation is to merge the first list only. The small copies are best merged when their file is changed for another reason.

## Limits

- The web findings come from the code and its stores; no page was opened in a browser.
- No model was loaded, no llama-server or llama-bench was started, and the findings about other hardware (Intel hybrid CPUs, Intel and mobile AMD iGPUs, multipath, two sockets, Vulkan on NVIDIA) were not tried on it.
- llama.cpp's behaviour was read in a local checkout at `e805ea6e4`.
- The memory formulas of `S/tuning/memory.ts` were read but not compared with a real load.
- The agents only searched `defects.md`, so a low finding may restate a decision recorded there.
