# SC-002 baseline spot-check (2026-12-14)

Compared baseline.json cells with direct git commands (generation SHA of main: ebe5cfb7aabc).

- main: sha ebe5cfb7aabc; packages/cli version 0.11.0-rc.18; main..ref ahead 0, behind 0
- cli-v0.10.0: sha d2f28d7e6067; packages/cli version 0.10.0; main..ref ahead 0, behind 106
- cli-v0.11.0-rc.18: sha 9339ef6f28c3; packages/cli version 0.11.0-rc.18; main..ref ahead 0, behind 2

- specs/003-release-channels @ main: yes
- specs/003-release-channels @ cli-v0.10.0: no
- specs/003-release-channels @ cli-v0.11.0-rc.18: yes
- specs/010-tailscale-ingress @ main: yes
- specs/010-tailscale-ingress @ cli-v0.10.0: no
- specs/010-tailscale-ingress @ cli-v0.11.0-rc.18: yes
- specs/001-web-state-freshness @ main: yes
- specs/001-web-state-freshness @ cli-v0.10.0: yes
- specs/001-web-state-freshness @ cli-v0.11.0-rc.18: yes
- F05 symbol verifySignature @ main: yes
- F05 symbol verifySignature @ cli-v0.10.0: no
- F13 symbol tsconfig.app.json @ main: yes
- F13 symbol tsconfig.app.json @ cli-v0.10.0: no
- #622 symbol isolateProjectNetworks @ main: yes
- #622 symbol isolateProjectNetworks @ cli-v0.10.0: no
- F15 symbol assertArchiveUsable @ main: yes
- F15 symbol assertArchiveUsable @ cli-v0.10.0: no

Result: every ref, version, ahead/behind count, spec-presence cell and symbol cell sampled matches the committed baseline.json.
