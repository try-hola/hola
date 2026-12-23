# Deferred work — spec 024

Duplicate search on 2026-12-23 with `gh api -X GET search/issues -f q='repo:try-hola/<repo> is:issue <keywords>'`
for `KEV`, `known exploited`, `supersession`, `superseded`, `kev snapshot`, `amendment A2` in
try-hola/apps and try-hola/hola: no existing issue covers this work (the hola hits for
"superseded" are unrelated: #413, #484, #12, #238).

| Task | Issue | Why deferred |
|---|---|---|
| T046 | [try-hola/apps#317](https://github.com/try-hola/apps/issues/317) Commit the first reviewed KEV snapshot | the published feed was unreachable from the authoring environment (proxy refused the host); a snapshot must come from the real feed and be reviewed |
| T045 | [try-hola/apps#318](https://github.com/try-hola/apps/issues/318) Turn on supersession data once the oldest supported Hola accepts A2 | owner action; rollout order |
| T044 | [try-hola/apps#319](https://github.com/try-hola/apps/issues/319) Automate the KEV snapshot refresh as a reviewed pull request | follow-up; the build never fetches the feed |
| T043 | [try-hola/apps#320](https://github.com/try-hola/apps/issues/320) Record known-exploited listings that appear after a version is published | owner decision (research R2 limit) |

Docker-gated integration suites (`*.it.ts`) were not run (another session holds Docker). This
spec adds no integration test and changes no Docker-facing code path, so no issue is filed for them.
