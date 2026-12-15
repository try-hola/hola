# Contract: manifest fields (shared between try-hola/apps and try-hola/hola)

## `minHolaVersion` (root, optional, string)

- This is the oldest Hola release this **bundle version** runs on. It is a floor, not a range.
- Grammar: `^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`. Ordering follows semver precedence; a prerelease ranks below its release (`0.11.0-rc.18 < 0.11.0`).
- Declare it ONLY for a required-class feature introduced at or after the enforcement release. Never declare it for an optional/degradable feature.
- Hosts that enforce refuse install and upgrade below the floor. Hosts that predate enforcement never see the version at all, because the catalog lists it under `gatedVersions[]`.
- A malformed value is refused (validator and server).

## `ingress.largeUploads` (optional, boolean)

- `true` asks for the long request window on this app's own host (fixed one hour). It applies only on hosts whose stack advertises the upload lane.
- Optional/degradable: on any other host the app installs normally, and uploads still have the 60 s window.
- No request-body size cap is added by Hola. The proxy imposes none; the app's own limit applies.

## Feature classes

| Block | Class |
|---|---|
| `auth`, `consumes`, `provides`, `accepts`, `security`, `backup`, `restore` | required |
| `push`, `profiles`, `multiInstance`, `ingress.largeUploads`, `upgrade` | optional/degradable |
